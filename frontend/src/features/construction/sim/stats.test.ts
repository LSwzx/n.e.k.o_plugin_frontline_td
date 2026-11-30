// Construction stats, milli-work BuildSpeed, paidCostBp anti-arbitrage lock,
// road-segment tag scoping, and requiresUnlock command gating (ADR 0067).
import { describe, expect, it } from 'vitest';
import type { ContentDb } from '../../../content/index';
import { loadContent } from '../../../content/index';
import type { EntityHandle, FactionModifierInput } from '../../../core/index';
import { MILLI, contentId, evaluateStat, floorDiv } from '../../../core/index';
import { restoreSimulation, type SimModule } from '../../../kernel/index';
import { CombatDied } from '../../combat/protocol';
import { CARGO_SLOTS, CargoStore, roadSegmentParts, sget } from '../../logistics/sim/index';
import {
  ActivateCommand,
  BuildCost,
  BuildSpeed,
  CancelCommand,
  PlaceCommand,
  SalvageRate,
  UpgradeLinksCommand,
} from '../protocol';
import { Construction, RoadSegment, Salvage, Structure } from './components';
import { deliveredAllowed } from './spawn';
import {
  BASE,
  CYCLE,
  DEPOT,
  F1,
  MATERIAL,
  STATION,
  buildWorld,
  makeWorld,
  run,
  structureInit,
} from './test-world';

const DB = loadContent();
const W = 60;
const H = 30;
const FLAT = Array.from({ length: H }, () => '.'.repeat(W));

function baseStart(stock = 200) {
  return {
    faction: F1,
    units: [],
    stock: new Map([[MATERIAL, stock]]),
    structures: [{ kind: BASE.index, x: 2, y: 2 }],
  };
}

function createDomainDriver(
  initialMods: readonly FactionModifierInput[] = [],
  initialUnlocks: readonly string[] = [],
) {
  let activeMods: readonly FactionModifierInput[] = initialMods;
  let activeUnlocks: readonly string[] = initialUnlocks;
  let dirty = true;

  const mod: SimModule = {
    id: 'frontline_td:test.construction_domains',
    install(builder) {
      const modDomain = builder.claimModifierDomain('frontline_td:test.construction_mods');
      const unlockDomain = builder.claimUnlockDomain('frontline_td:test.construction_unlocks');
      builder.onStart((ctx) => {
        ctx.setModifierDomain(modDomain, F1, activeMods);
        ctx.setUnlockDomain(unlockDomain, F1, activeUnlocks);
        dirty = false;
      });
      builder.system({
        id: 'frontline_td:test.construction_domains.sync',
        phase: 'command',
        run(ctx) {
          if (!dirty) {
            return;
          }
          dirty = false;
          ctx.setModifierDomain(modDomain, F1, activeMods);
          ctx.setUnlockDomain(unlockDomain, F1, activeUnlocks);
        },
      });
      builder.probe('frontline_td:test.site_progress_milli', (ctx) => {
        const cons = ctx.read(Construction);
        for (const id of ctx.query([Construction, Structure])) {
          return cons.progress[id] ?? 0;
        }
        return -1;
      });
      builder.probe('frontline_td:test.site_total_milli', (ctx) => {
        const cons = ctx.read(Construction);
        for (const id of ctx.query([Construction, Structure])) {
          return cons.total[id] ?? 0;
        }
        return -1;
      });
      builder.probe('frontline_td:test.salvage_milli', (ctx) => {
        const store = ctx.read(CargoStore);
        let sum = 0;
        for (const id of ctx.query([Salvage, CargoStore])) {
          for (let i = 0; i < CARGO_SLOTS; i++) {
            sum += sget(store, 'amt', i, id);
          }
        }
        return sum;
      });
      builder.probe('frontline_td:test.road_cap0', (ctx) => {
        const store = ctx.read(CargoStore);
        for (const id of ctx.query([RoadSegment, CargoStore])) {
          return sget(store, 'cap', 0, id);
        }
        return -1;
      });
      builder.probe('frontline_td:test.road_progress_milli', (ctx) => {
        const cons = ctx.read(Construction);
        for (const id of ctx.query([RoadSegment, Construction])) {
          return cons.progress[id] ?? 0;
        }
        return -1;
      });
      builder.probe('frontline_td:test.paid_cost_bp', (ctx) => {
        const st = ctx.read(Structure);
        let latest = -1;
        for (const id of ctx.query([Structure])) {
          latest = st.paidCostBp[id] ?? -1;
        }
        return latest;
      });
    },
  };

  return {
    module: mod,
    setModifiers(next: readonly FactionModifierInput[]) {
      activeMods = next;
      dirty = true;
    },
    setUnlocks(next: readonly string[]) {
      activeUnlocks = next;
      dirty = true;
    },
  };
}

describe('construction stats and milli-work', () => {
  it('BuildSpeed accelerates mid-build progress and preserves earned milli-work when buff expires', () => {
    const driver = createDomainDriver();
    const w = makeWorld({
      rows: FLAT,
      starts: [baseStart(200)],
      extraModules: [driver.module],
    });
    w.issue(PlaceCommand.type, { kind: STATION.id, x: 10, y: 10, blueprint: false });
    // Let deliveries finish completely (20 units takes a few cycles).
    run(w, CYCLE * 4);
    const totalMilli = w.sim.probes()['frontline_td:test.site_total_milli'] ?? 0;
    expect(totalMilli).toBe((STATION.build?.timeTicks ?? 120) * MILLI);

    const beforeBuff = w.sim.probes()['frontline_td:test.site_progress_milli'] ?? 0;
    expect(beforeBuff).toBeGreaterThan(0);

    // Apply +100% BuildSpeed for 10 ticks -> 2000 milli-work per tick.
    driver.setModifiers([
      {
        stat: BuildSpeed.id,
        op: 'rate_bp',
        value: 10000,
        source: 'frontline_td:test.overdrive',
        tags: ['frontline_td:kind.structure'],
      },
    ]);
    run(w, 10);
    const afterBuff = w.sim.probes()['frontline_td:test.site_progress_milli'] ?? 0;
    expect(afterBuff - beforeBuff).toBe(10 * 2 * MILLI);

    // Expire buff: progress must NOT regress and resumes at baseline 1000/tick.
    driver.setModifiers([]);
    run(w, 1);
    const afterExpire1 = w.sim.probes()['frontline_td:test.site_progress_milli'] ?? 0;
    expect(afterExpire1 - afterBuff).toBe(MILLI);
  });

  it('BuildCost scales site demand and demolition computes salvage from paid cost capped at maxPaid', () => {
    const expectedCostBp = evaluateStat(BuildCost, 10000, 0, -5000, []);
    const origMaterialMilli = STATION.build?.cost[0]?.milli ?? 20000;
    const expectedPaidMilli = floorDiv(origMaterialMilli * expectedCostBp, 10000);
    const salvageBp = STATION.build?.salvageBp ?? 0;
    const expectedBaseSalvage = floorDiv(expectedPaidMilli * salvageBp, 10000);
    expect(expectedBaseSalvage).toBeLessThan(expectedPaidMilli);

    // Case 1: SalvageRate = 1.0x on discounted structure must NOT yield lossless 100% refund.
    const w1 = makeWorld({
      rows: FLAT,
      starts: [baseStart(200)],
      extraModules: [
        createDomainDriver([
          {
            stat: BuildCost.id,
            op: 'rate_bp',
            value: -5000,
            source: 'frontline_td:test.discount',
          },
        ]).module,
      ],
    });
    w1.issue(PlaceCommand.type, { kind: STATION.id, x: 10, y: 10, blueprint: false });
    run(w1, 2);
    const site1 = Number(w1.structures().handles[1]);
    expect(w1.inspect(site1)?.slots?.[0]?.required).toBe(expectedPaidMilli);
    run(w1, CYCLE * 6 + (STATION.build?.timeTicks ?? 120));
    const opInsp = w1.inspect(site1);
    expect(opInsp?.state).toBe('operational');
    // Operational inspection must guard ctx.has(Construction) and never read 0xFFFFFFFF DEV poison.
    expect(opInsp?.progress).toBe(0);
    expect(opInsp?.total).toBe(0);
    expect(opInsp?.progressBp).toBe(10000);

    w1.issue(CancelCommand.type, { targets: [site1] });
    run(w1, (STATION.build?.demolishTicks ?? 60) + 3);
    expect(w1.sim.probes()['frontline_td:test.salvage_milli']).toBe(expectedBaseSalvage);

    // Case 2: SalvageRate = +20000 rate_bp scales baseSalvage; mult_bp = 20000 (3x) caps at maxPaid.
    const driver2 = createDomainDriver([
      {
        stat: BuildCost.id,
        op: 'rate_bp',
        value: -5000,
        source: 'frontline_td:test.discount',
      },
    ]);
    const w2 = makeWorld({
      rows: FLAT,
      starts: [baseStart(200)],
      extraModules: [driver2.module],
    });
    w2.issue(PlaceCommand.type, { kind: STATION.id, x: 10, y: 10, blueprint: false });
    run(w2, 2);
    const site2 = Number(w2.structures().handles[1]);
    run(w2, CYCLE * 6 + (STATION.build?.timeTicks ?? 120));
    driver2.setModifiers([
      {
        stat: SalvageRate.id,
        op: 'mult_bp',
        value: 20000,
        source: 'frontline_td:test.salvage_mastery',
      },
    ]);
    w2.issue(CancelCommand.type, { targets: [site2] });
    run(w2, (STATION.build?.demolishTicks ?? 60) + 3);
    const salvageMilli = w2.sim.probes()['frontline_td:test.salvage_milli'] ?? 0;
    expect(salvageMilli).toBe(expectedPaidMilli);
    expect(salvageMilli).toBeLessThan(origMaterialMilli);
  });

  it('SalvageRate scales refund normally when below the paidCostBp ceiling', () => {
    const driver = createDomainDriver([
      {
        stat: SalvageRate.id,
        op: 'rate_bp',
        value: 10000,
        source: 'frontline_td:test.salvage_bonus',
      },
    ]);
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(DEPOT, 10, 10) }],
      starts: [baseStart(200)],
      extraModules: [driver.module],
    });
    const depot = Number(w.structures().handles[1]);
    const baseRefund = floorDiv(
      (DEPOT.build?.cost[0]?.milli ?? 0) * (DEPOT.build?.salvageBp ?? 0),
      10000,
    );
    const expectedScaled = evaluateStat(SalvageRate, baseRefund, 0, 10000, []);
    const origCost = DEPOT.build?.cost[0]?.milli ?? 0;
    expect(expectedScaled).toBeGreaterThan(baseRefund);
    expect(expectedScaled).toBeLessThan(origCost);

    w.issue(CancelCommand.type, { targets: [depot] });
    run(w, (DEPOT.build?.demolishTicks ?? 60) + 3);
    expect(w.sim.probes()['frontline_td:test.salvage_milli']).toBe(expectedScaled);
  });

  it('road segments tag SubjectTags and scale cost + speed via BuildCost and BuildSpeed', () => {
    const driver = createDomainDriver([
      {
        stat: BuildCost.id,
        op: 'rate_bp',
        value: -5000,
        source: 'frontline_td:test.road_discount',
        tags: ['frontline_td:kind.road_segment'],
      },
      {
        stat: BuildSpeed.id,
        op: 'rate_bp',
        value: 10000,
        source: 'frontline_td:test.road_fast',
        tags: ['frontline_td:kind.road_segment'],
      },
    ]);
    const w = makeWorld({
      rows: Array.from({ length: 8 }, () => '.'.repeat(40)),
      entities: [{ parts: structureInit(BASE, 2, 2) }, { parts: structureInit(STATION, 24, 2) }],
      starts: [{ faction: F1, units: [], stock: new Map([[MATERIAL, 500]]) }],
      segmentParts: [roadSegmentParts],
      extraModules: [driver.module],
    });
    w.issue(UpgradeLinksCommand.type, {
      links: [{ a: Number(w.handles[0]), b: Number(w.handles[1]) }],
      level: 1,
    });
    // Wait for the first segment to appear.
    let segHandle = 0;
    for (let t = 0; t < CYCLE * 2 && segHandle === 0; t++) {
      w.sim.step();
      segHandle = w.roadworks().segments.handles[0] ?? 0;
    }
    expect(segHandle).toBeGreaterThan(0);
    const lvl = DB.logistics.roadLevels[1];
    const segCells = DB.logistics.segmentCells;
    const baseSegCost = (lvl?.cost?.[0]?.milli ?? 0) * segCells;
    const expectedCostBp = evaluateStat(BuildCost, 10000, 0, -5000, []);
    const expectedSegCost = floorDiv(baseSegCost * expectedCostBp, 10000);
    // Road segment inspection includes road_segment-scoped BuildSpeed (Construction),
    // while BuildCost (bound to Blueprint) does not apply once the segment is spawned.
    const insp = w.sim.inspect(F1, segHandle as unknown as EntityHandle);
    expect(insp?.modifiers.some((m) => m.stat === BuildCost.id)).toBe(false);
    expect(insp?.modifiers.some((m) => m.stat === BuildSpeed.id)).toBe(true);
    expect(expectedSegCost).toBeLessThan(baseSegCost);
    expect(w.sim.probes()['frontline_td:test.road_cap0']).toBe(expectedSegCost);

    // Wait for deliveries to begin progress, then verify 2000 milli-work/tick rate and completion.
    for (
      let t = 0;
      t < CYCLE * 6 && (w.sim.probes()['frontline_td:test.road_progress_milli'] ?? 0) === 0;
      t++
    ) {
      w.sim.step();
    }
    const p0 = w.sim.probes()['frontline_td:test.road_progress_milli'] ?? 0;
    expect(p0).toBeGreaterThan(0);
    w.sim.step();
    const p1 = w.sim.probes()['frontline_td:test.road_progress_milli'] ?? 0;
    expect(p1 - p0).toBe(2 * MILLI);

    for (let t = 0; t < CYCLE * 8 && (w.roadworks().projects.built[0] ?? 0) === 0; t++) {
      w.sim.step();
    }
    expect(w.roadworks().projects.built[0] ?? 0).toBeGreaterThan(0);
  });

  it('PlaceCommand rejects locked structures and allows placement once unlocked', () => {
    const turret = DB.structures.byId('frontline_td:turret');
    if (turret === undefined) {
      throw new Error('turret missing');
    }
    const gatedTurret = {
      ...turret,
      requiresUnlock: contentId('frontline_td:unlock.turret'),
    };
    const gatedDb: ContentDb = {
      ...DB,
      structures: {
        list: DB.structures.list.map((s) => (s.id === turret.id ? gatedTurret : s)),
        byId: (id) => (id === turret.id ? gatedTurret : DB.structures.byId(id)),
        byIndex: (idx) => (idx === turret.index ? gatedTurret : DB.structures.byIndex(idx)),
      },
    };
    const driver = createDomainDriver([], []);
    const w = makeWorld({
      db: gatedDb,
      rows: FLAT,
      starts: [baseStart(200)],
      extraModules: [driver.module],
    });

    w.issue(PlaceCommand.type, { kind: turret.id, x: 10, y: 10, blueprint: false });
    w.issue(PlaceCommand.type, { kind: turret.id, x: 14, y: 10, blueprint: true });
    run(w, 2);
    expect(w.rejections()).toEqual(['locked', 'locked']);
    expect(w.structures().handles.length).toBe(1);

    driver.setUnlocks(['frontline_td:unlock.turret']);
    run(w, 1);
    w.issue(PlaceCommand.type, { kind: turret.id, x: 10, y: 10, blueprint: false });
    run(w, 2);
    expect(w.rejections()).toEqual([]);
    expect(w.structures().handles.length).toBe(2);
  });

  it('BuildCost supports surcharges > 6.55x up to 100x cap on sites, paidCostBp, and roads', () => {
    // mult_bp: 90000 -> 10x (100_000 bp > u16 65535); mult_bp: 2_000_000 -> capped at 1_000_000 bp (100x).
    const driver = createDomainDriver([
      {
        stat: BuildCost.id,
        op: 'mult_bp',
        value: 90000,
        source: 'frontline_td:test.surcharge_10x',
      },
    ]);
    const w = makeWorld({
      rows: Array.from({ length: 12 }, () => '.'.repeat(40)),
      entities: [{ parts: structureInit(BASE, 2, 2) }, { parts: structureInit(STATION, 24, 2) }],
      starts: [{ faction: F1, units: [], stock: new Map([[MATERIAL, 500]]) }],
      segmentParts: [roadSegmentParts],
      extraModules: [driver.module],
    });
    w.issue(PlaceCommand.type, { kind: STATION.id, x: 10, y: 7, blueprint: false });
    w.issue(UpgradeLinksCommand.type, {
      links: [{ a: Number(w.handles[0]), b: Number(w.handles[1]) }],
      level: 1,
    });
    run(w, 2);
    expect(w.rejections()).toEqual([]);

    const siteHandle = Number(w.structures().handles[2]);
    const origStationCost = STATION.build?.cost[0]?.milli ?? 20000;
    expect(w.inspect(siteHandle)?.slots?.[0]?.required).toBe(origStationCost * 10);
    expect(w.sim.probes()['frontline_td:test.paid_cost_bp']).toBe(100_000);

    const lvl = DB.logistics.roadLevels[1];
    const baseSegCost = (lvl?.cost?.[0]?.milli ?? 0) * DB.logistics.segmentCells;
    expect(w.sim.probes()['frontline_td:test.road_cap0']).toBe(baseSegCost * 10);

    // Extreme surcharge beyond 100x clamps cleanly at BuildCost max (1_000_000 bp = 100x).
    driver.setModifiers([
      {
        stat: BuildCost.id,
        op: 'mult_bp',
        value: 2_000_000,
        source: 'frontline_td:test.surcharge_cap',
      },
    ]);
    run(w, 1);
    w.issue(PlaceCommand.type, { kind: DEPOT.id, x: 14, y: 7, blueprint: false });
    run(w, 2);
    expect(w.rejections()).toEqual([]);
    const depotHandle = Number(w.structures().handles[3]);
    const origDepotCost = DEPOT.build?.cost[0]?.milli ?? 30000;
    expect(w.inspect(depotHandle)?.slots?.[0]?.required).toBe(origDepotCost * 100);
    expect(w.sim.probes()['frontline_td:test.paid_cost_bp']).toBe(1_000_000);
  });

  it('blueprints attach SubjectTags and deliveredAllowed uses BigInt without MAX_SAFE_INTEGER overflow', () => {
    const driver = createDomainDriver([
      {
        stat: BuildCost.id,
        op: 'rate_bp',
        value: -2000,
        source: 'frontline_td:test.logistics_discount',
        tags: ['frontline_td:cat.logistics'],
      },
    ]);
    let bigDeliveredResult = -1;
    const probeMod: SimModule = {
      id: 'frontline_td:test.delivered_bigint',
      install(builder) {
        builder.onStart((ctx) => {
          ctx.spawn([
            [
              CargoStore,
              {
                cargo0: MATERIAL,
                baseCap0: 0,
                cap0: 10_000_000,
                amt0: 5_000_000,
                cls0: 1,
                flags0: 2, // SLOT_SITE
                since0: 1,
                rate0: 0,
                unmet0: 0,
                bottleneck: 0,
              },
            ],
          ]);
        });
        builder.system({
          id: 'frontline_td:test.delivered_bigint.check',
          phase: 'construction',
          run(ctx) {
            for (const id of ctx.query([CargoStore])) {
              const store = ctx.read(CargoStore);
              if (sget(store, 'cap', 0, id) === 10_000_000) {
                bigDeliveredResult = deliveredAllowed(ctx, id, 2_000_000_000);
              }
            }
          },
        });
      },
    };
    const w = makeWorld({
      rows: FLAT,
      starts: [baseStart(200)],
      extraModules: [driver.module, probeMod],
    });
    w.issue(PlaceCommand.type, { kind: STATION.id, x: 10, y: 10, blueprint: true });
    run(w, 2);
    const bpHandle = w.structures().handles[1] as unknown as EntityHandle;
    const bpInsp = w.sim.inspect(F1, bpHandle);
    expect(bpInsp?.modifiers.some((m) => m.stat === BuildCost.id && m.value === -2000)).toBe(true);
    // 2_000_000_000 * 5_000_000 = 1e16 (> MAX_SAFE_INTEGER), divided by 10_000_000 = 1_000_000_000.
    expect(bigDeliveredResult).toBe(1_000_000_000);
  });

  it('SalvageRate add modifier refunds on salvageBp: 0 structures up to maxPaid', () => {
    const zeroSalvageStation = {
      ...STATION,
      build: {
        cost: STATION.build?.cost ?? [{ cargo: MATERIAL, milli: 20_000 }],
        timeTicks: STATION.build?.timeTicks ?? 120,
        demolishTicks: 1,
        salvageBp: 0,
        category: 'logistics' as const,
      },
    };
    const customDb: ContentDb = {
      ...DB,
      structures: {
        list: DB.structures.list.map((s) => (s.id === STATION.id ? zeroSalvageStation : s)),
        byId: (id) => (id === STATION.id ? zeroSalvageStation : DB.structures.byId(id)),
        byIndex: (idx) => (idx === STATION.index ? zeroSalvageStation : DB.structures.byIndex(idx)),
      },
    };
    const driver = createDomainDriver([
      {
        stat: SalvageRate.id,
        op: 'add',
        value: 5000,
        source: 'frontline_td:test.salvage_add_zero_bp',
      },
    ]);
    const w = makeWorld({
      db: customDb,
      rows: FLAT,
      entities: [{ parts: structureInit(zeroSalvageStation, 10, 10) }],
      extraModules: [driver.module],
    });
    w.issue(CancelCommand.type, { targets: [Number(w.handles[0])] });
    run(w, 4);
    expect(w.sim.probes()['frontline_td:test.salvage_milli']).toBe(5000);
  });

  it('blueprint unlock revocation rejects ActivateCommand, reports waiting: locked, and blocks activation until re-unlocked', () => {
    const turret = DB.structures.byId('frontline_td:turret');
    if (turret === undefined) {
      throw new Error('turret missing');
    }
    const gatedTurret = {
      ...turret,
      requiresUnlock: contentId('frontline_td:unlock.turret'),
    };
    const gatedDb: ContentDb = {
      ...DB,
      structures: {
        list: DB.structures.list.map((s) => (s.id === turret.id ? gatedTurret : s)),
        byId: (id) => (id === turret.id ? gatedTurret : DB.structures.byId(id)),
        byIndex: (idx) => (idx === turret.index ? gatedTurret : DB.structures.byIndex(idx)),
      },
    };
    const driver = createDomainDriver([], ['frontline_td:unlock.turret']);
    const w = makeWorld({
      db: gatedDb,
      rows: FLAT,
      starts: [baseStart(200)],
      extraModules: [driver.module],
    });

    // Place two blueprints while unlocked: one activated (out-of-coverage at (18,10) so it waits), one unactivated.
    w.issue(PlaceCommand.type, { kind: turret.id, x: 18, y: 10, blueprint: true });
    w.issue(PlaceCommand.type, { kind: turret.id, x: 10, y: 10, blueprint: true });
    run(w, 2);
    const waitingBp = Number(w.structures().handles[1]);
    const unactivatedBp = Number(w.structures().handles[2]);
    w.issue(ActivateCommand.type, { blueprints: [waitingBp] });
    run(w, 2);
    expect(w.rejections()).toEqual([]);

    // Revoke unlock before activation / site start.
    driver.setUnlocks([]);
    run(w, 2);

    // ActivateCommand rejects 'locked' on the unactivated locked blueprint.
    w.issue(ActivateCommand.type, { blueprints: [unactivatedBp] });
    run(w, 2);
    expect(w.rejections()).toEqual(['locked']);
    expect(w.structures().state[2]).toBe(0); // stays unactivated blueprint

    // Activated blueprint reports waiting: 'locked' and stays blocked even once coverage arrives.
    expect(w.inspect(waitingBp)?.waiting).toBe('locked');
    // Build a station at (15, 10) (connected to BASE at (2,2), service=4 covers (18,10)) and wait until operational (state === 3).
    w.issue(PlaceCommand.type, { kind: STATION.id, x: 15, y: 10, blueprint: false });
    run(w, 2);
    for (let t = 0; t < CYCLE * 20 && w.structures().state[3] !== 3; t++) {
      w.sim.step();
    }
    expect(w.structures().state[3]).toBe(3); // station is operational and covers (18, 10)
    run(w, CYCLE * 2);
    expect(w.structures().state[1]).toBe(1); // still waiting, not converted to site while locked
    expect(w.inspect(waitingBp)?.waiting).toBe('locked');

    // Re-unlocking allows the waiting blueprint to convert to a site on the next cycle.
    driver.setUnlocks(['frontline_td:unlock.turret']);
    run(w, CYCLE + 2);
    const chAfter = w.structures();
    const convertedIdx = chAfter.x.findIndex((x, i) => x === 18 && chAfter.y[i] === 10);
    expect(convertedIdx).toBeGreaterThanOrEqual(0);
    expect(chAfter.state[convertedIdx]).toBe(2); // STATE_SITE
  });

  it('BuildCost = 1_000_000 locks paidCostBp across save/restore and clamps salvage with BigInt without i32 overflow', () => {
    const hugeStation = {
      ...STATION,
      build: {
        cost: [{ cargo: MATERIAL, milli: 30_000_000 }],
        timeTicks: 1,
        demolishTicks: 1,
        salvageBp: 5000,
        category: 'logistics' as const,
      },
    };
    const hugeDb: ContentDb = {
      ...DB,
      structures: {
        list: DB.structures.list.map((s) => (s.id === STATION.id ? hugeStation : s)),
        byId: (id) => (id === STATION.id ? hugeStation : DB.structures.byId(id)),
        byIndex: (idx) => (idx === STATION.index ? hugeStation : DB.structures.byIndex(idx)),
      },
    };
    const makeSiteOpts = (driverMod: SimModule) => ({
      rows: FLAT,
      starts: [baseStart(5_000)],
      extraModules: [driverMod],
    });
    const driverA = createDomainDriver([
      {
        stat: BuildCost.id,
        op: 'mult_bp',
        value: 2_000_000, // clamped to 1_000_000 bp (100x)
        source: 'frontline_td:test.max_cost',
      },
    ]);
    const wA = makeWorld(makeSiteOpts(driverA.module));
    wA.issue(PlaceCommand.type, { kind: STATION.id, x: 10, y: 10, blueprint: false });
    run(wA, 2);

    const chBefore = wA.structures();
    const rowIdx = chBefore.x.findIndex((x, i) => x === 10 && chBefore.y[i] === 10);
    expect(rowIdx).toBeGreaterThanOrEqual(0);
    expect(chBefore.paidCostBp[rowIdx]).toBe(1_000_000);
    const siteHandle = Number(chBefore.handles[rowIdx]);
    expect(wA.inspect(siteHandle)?.slots?.[0]?.required).toBe(
      (STATION.build?.cost[0]?.milli ?? 20_000) * 100,
    );

    // Save mid-run, drop BuildCost modifier, and restore into wB: paidCostBp must stay 1_000_000!
    const saved = wA.sim.serialize();
    const driverB = createDomainDriver([]);
    const wB = buildWorld(makeSiteOpts(driverB.module));
    wB.attach(restoreSimulation(wB.config, wB.modules, saved));

    const chRestored = wB.structures();
    const rIdx = chRestored.x.findIndex((x, i) => x === 10 && chRestored.y[i] === 10);
    expect(chRestored.paidCostBp[rIdx]).toBe(1_000_000);

    // Completed structure with 30_000_000 milli base cost and paidCostBp = 1_000_000:
    // 30_000_000 * 1_000_000 / 10_000 = 3_000_000_000 -> BigInt clamped to 2_000_000_000,
    // 50% salvage = 1_000_000_000 without i32 wraparound even after BuildCost reverts to 1x.
    const driverC = createDomainDriver([
      {
        stat: BuildCost.id,
        op: 'mult_bp',
        value: 2_000_000,
        source: 'frontline_td:test.max_cost',
      },
    ]);
    const wC = buildWorld({
      db: hugeDb,
      rows: FLAT,
      starts: [{ faction: F1, units: [], structures: [{ kind: STATION.index, x: 10, y: 10 }] }],
    });
    wC.modules.unshift(driverC.module);
    wC.open();
    run(wC, 1);
    const chC = wC.structures();
    expect(chC.paidCostBp[0]).toBe(1_000_000);
    driverC.setModifiers([]);
    run(wC, 1);
    expect(wC.structures().paidCostBp[0]).toBe(1_000_000);
    wC.issue(CancelCommand.type, { targets: [Number(chC.handles[0])] });
    run(wC, 4);
    expect(wC.sim.probes()['frontline_td:test.salvage_milli']).toBe(1_000_000_000);
  });

  it('BuildCost = 0 builds sites with zero required materials and stalls road segments when upstream node dies', () => {
    const driver = createDomainDriver([
      {
        stat: BuildCost.id,
        op: 'mult_bp',
        value: -10000, // 0 bp -> zero material cost
        source: 'frontline_td:test.free_build',
      },
    ]);
    let killUpstream = false;
    const upstreamKiller: SimModule = {
      id: 'frontline_td:test.kill_upstream',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.kill_upstream.sys',
          phase: 'resolve',
          emits: [CombatDied],
          run(ctx) {
            if (!killUpstream) {
              return;
            }
            killUpstream = false;
            const target = w.handles[0];
            if (target !== undefined) {
              ctx.emit(CombatDied, { handle: Number(target), faction: 1 });
              ctx.despawn(target);
            }
          },
        });
      },
    };
    const w = makeWorld({
      rows: Array.from({ length: 10 }, () => '.'.repeat(40)),
      entities: [{ parts: structureInit(BASE, 2, 2) }, { parts: structureInit(STATION, 24, 2) }],
      starts: [{ faction: F1, units: [], stock: new Map() }],
      segmentParts: [roadSegmentParts],
      extraModules: [driver.module, upstreamKiller],
    });

    // Zero-cost structure site builds with 0 stock and completes in timeTicks.
    w.issue(PlaceCommand.type, { kind: STATION.id, x: 10, y: 6, blueprint: false });
    run(w, 2);
    const siteIdx = w.structures().x.findIndex((x, i) => x === 10 && w.structures().y[i] === 6);
    const siteHandle = Number(w.structures().handles[siteIdx]);
    expect(w.structures().paidCostBp[siteIdx]).toBe(0);
    expect(w.inspect(siteHandle)?.slots?.[0]?.required).toBe(0);
    run(w, (STATION.build?.timeTicks ?? 120) + 2);
    expect(w.structures().state[siteIdx]).toBe(3); // STATE_OPERATIONAL

    // Zero-cost road segment starts progressing without stock, then stalls once upstream node dies.
    w.issue(UpgradeLinksCommand.type, {
      links: [{ a: Number(w.handles[0]), b: Number(w.handles[1]) }],
      level: 1,
    });
    run(w, 3);
    expect(w.roadworks().segments.handles.length).toBe(1);
    const progBeforeKill = w.sim.probes()['frontline_td:test.road_progress_milli'] ?? 0;
    expect(progBeforeKill).toBeGreaterThan(0);

    // Destroy upstream node (BASE at w.handles[0]): road segment progress must stall completely!
    killUpstream = true;
    run(w, 1);
    const progAtKill = w.sim.probes()['frontline_td:test.road_progress_milli'] ?? 0;
    run(w, 20);
    const progAfter = w.sim.probes()['frontline_td:test.road_progress_milli'] ?? 0;
    expect(progAfter).toBe(progAtKill);
    expect(w.roadworks().segments.handles.length).toBe(1);
    expect(w.roadworks().projects.built[0]).toBe(0);
  });
});
