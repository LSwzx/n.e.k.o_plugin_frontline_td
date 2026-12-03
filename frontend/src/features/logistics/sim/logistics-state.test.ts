// Site conversion, energy supply-state modifiers, set_priorities command
// validation, determinism, save/restore and terrain-blocker invalidation.
import { describe, expect, it } from 'vitest';
import { evaluateStat, toTick, toFactionId } from '../../../core/index';
import type { EntityHandle } from '../../../core/index';
import {
  defineModifier,
  Faction,
  InWorld,
  restoreSimulation,
  SubjectTags,
  UnderConstruction,
} from '../../../kernel/index';
import type { ModifierDomainWriter, SimModule, SystemContext } from '../../../kernel/index';
import type { LinkPath } from './roads';
import { MoveCommand, MoveSpeed, Position } from '../../movement/sim/index';
import {
  CARGO_CONSTRUCTION,
  CARGO_PRODUCTION,
  CARGO_RESERVE,
  CargoCapacity,
  LogisticsLoad,
  MAX_CARGO_MILLI,
  SLOT_EXPORT,
  SetPrioritiesCommand,
  SupplyUpkeep,
} from '../protocol';
import { exportStoreInit, roadSegmentParts, structureParts, unitParts } from './parts';
import { SiteStore } from './components';
import {
  CargoStore,
  EnergyEmptyModifier,
  EnergyLowModifier,
  PowerOutModifier,
  readLiveSlot,
} from './index';
import {
  CYCLE,
  DB,
  ENERGY,
  F1,
  buildWorld,
  consumerParts,
  demandSlot,
  makeWorld,
  moverParts,
  nodeParts,
  run,
  storeInit,
} from './test-world';

const W = 80;
const H = 40;
const FLAT = Array.from({ length: H }, () => '.'.repeat(W));
const WAREHOUSE = { connect: 600, service: 15, vehicles: 12, warehouse: true };

describe('logistics state', () => {
  it('site conversion: dropping UnderConstruction installs the operational profile', () => {
    const depot = DB.structures.byId('frontline_td:supply_depot');
    expect(depot).toBeDefined();
    const w = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: structureParts(depot ?? ({} as never), 30, 4, 'site', 0) },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 10]]) }],
    });
    // Claim UnderConstruction in a helper module and drop it at tick 2.
    const helper: SimModule = {
      id: 'frontline_td:test.uc',
      install(builder) {
        const ucW = builder.claimWriter(UnderConstruction);
        builder.system({
          id: 'frontline_td:test.uc.drop',
          phase: 'cleanup',
          run(ctx) {
            if (ctx.tick === 2) {
              ctx.removeComponent(ucW, w.handles[1] ?? (0 as EntityHandle));
            }
          },
        });
      },
    };
    w.modules.push(helper);
    w.open();
    run(w.sim, 2);
    run(w.sim, 2);
    const section = w.inspect(1);
    // SiteStore removed; the depot's operational reserve slots are live
    // (energy 100u + ammo 100u).
    expect(section?.slots).toHaveLength(2);
    expect(section?.slots[0]?.class).toBe('reserve');
    expect(section?.slots[0]?.capacity).toBe(100_000);
    expect(section?.slots[1]?.class).toBe('reserve');
    expect(section?.slots[1]?.capacity).toBe(100_000);
  });

  it('energy modifiers: low, empty, cleared after refill', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        {
          parts: moverParts(6, 6, storeInit([{ cargo: ENERGY, cap: 60000, amt: 10000, cls: 0 }])),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 1000]]) }],
    });
    run(w.sim, CYCLE);
    // Lifeline demand refills from the warehouse, so the low state is gone
    // after one cycle.
    let out = w.sim.inspect(F1, w.handles[1] ?? (0 as EntityHandle));
    expect(out?.modifiers.map((m) => m.source)).not.toContain(EnergyLowModifier.id);

    // Now force the battery low: amt 10000 < 60000*3000/10000 = 18000 with
    // no stock to refill it.
    const w2 = makeWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        {
          parts: moverParts(6, 6, storeInit([{ cargo: ENERGY, cap: 60000, amt: 10000, cls: 0 }])),
        },
      ],
    });
    run(w2.sim, CYCLE);
    out = w2.sim.inspect(F1, w2.handles[1] ?? (0 as EntityHandle));
    const lowMod = out?.modifiers.find((m) => m.source === EnergyLowModifier.id);
    expect(lowMod?.value).toBe(-7500);

    const w3 = makeWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: moverParts(6, 6, storeInit([{ cargo: ENERGY, cap: 60000, amt: 0, cls: 0 }])) },
        // Empty non-lifeline (reserve/production/export) energy stores must NEVER
        // receive EnergyLow/Empty or PowerOut modifiers (structures.ts parity).
        {
          parts: nodeParts(
            12,
            6,
            { connect: 200, service: 5, vehicles: 4 },
            storeInit([
              { cargo: ENERGY, cap: 100_000, amt: 0, cls: CARGO_RESERVE },
              { cargo: ENERGY, cap: 50_000, amt: 0, cls: CARGO_PRODUCTION, flags: SLOT_EXPORT },
            ]),
          ),
        },
      ],
    });
    run(w3.sim, CYCLE);
    out = w3.sim.inspect(F1, w3.handles[1] ?? (0 as EntityHandle));
    const emptyMod = out?.modifiers.find((m) => m.source === EnergyEmptyModifier.id);
    expect(emptyMod?.value).toBe(DB.logistics.emptySpeedBp);
    // Empty is a hard stop, not a crawl: the stage-3 product zeroes at -10000.
    expect(emptyMod?.value).toBe(-10000);
    expect(out?.modifiers.map((m) => m.source) ?? []).not.toContain(EnergyLowModifier.id);
    expect(out?.modifiers.map((m) => m.source) ?? []).not.toContain(PowerOutModifier.id);
    const depotOut = w3.sim.inspect(F1, w3.handles[2] ?? (0 as EntityHandle));
    expect(depotOut?.modifiers ?? []).toHaveLength(0);
  });

  it('rejects invalid priority permutations without mutating', () => {
    const w = makeWorld({ rows: FLAT, entities: [{ parts: nodeParts(4, 4, WAREHOUSE) }] });
    for (const order of [['construction'], ['production', 'production'], ['x']]) {
      w.sim.submit({
        tick: toTick(1),
        issuer: F1,
        type: SetPrioritiesCommand.type,
        payload: { order },
      });
    }
    run(w.sim, 2);
    expect(w.network().priorities).toEqual(['lifeline', 'construction', 'production', 'reserve']);
  });

  it('deterministic: identical runs hash equally', () => {
    const opts = {
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: nodeParts(30, 4, { connect: 400, service: 30, vehicles: 8 }) },
        {
          parts: consumerParts(50, 4, storeInit([demandSlot(ENERGY, 20000, CARGO_CONSTRUCTION)])),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 100]]) }],
    };
    const a = makeWorld(opts);
    const b = makeWorld(opts);
    run(a.sim, CYCLE * 2 + 7);
    run(b.sim, CYCLE * 2 + 7);
    expect(a.sim.hash()).toBe(b.sim.hash());
  });

  it('save/restore mid-cycle: equal hash and identical network channel', () => {
    const opts = {
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: nodeParts(30, 4, { connect: 400, service: 30, vehicles: 8 }) },
        {
          parts: consumerParts(50, 4, storeInit([demandSlot(ENERGY, 20000, CARGO_CONSTRUCTION)])),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 100]]) }],
    };
    const a = makeWorld(opts);
    run(a.sim, CYCLE + 10); // mid-cycle
    const saved = a.sim.serialize();

    const b = buildWorld(opts);
    const restored = restoreSimulation(b.config, b.modules, saved);
    b.attach(restored);
    // Same hash at the save point; derived topology rebuilds lazily.
    run(a.sim, CYCLE);
    run(restored, CYCLE);
    expect(restored.hash()).toBe(a.sim.hash());
    const na = a.network();
    const nb = b.network();
    expect(JSON.stringify(nb.stock)).toBe(JSON.stringify(na.stock));
    expect([...nb.links.a]).toEqual([...na.links.a]);
    expect([...nb.links.pathCells]).toEqual([...na.links.pathCells]);
    expect([...nb.nodes.handles]).toEqual([...na.nodes.handles]);
    expect(nb.priorities).toEqual(na.priorities);
  });

  it('terrain blocker change invalidates the topology', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: nodeParts(30, 4, { connect: 400, service: 30, vehicles: 8 }) },
        { parts: consumerParts(50, 4, storeInit([demandSlot(ENERGY, 20000, CARGO_CONSTRUCTION)])) },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 100]]) }],
    });
    run(w.sim, CYCLE);
    expect(w.network().links.a.length).toBe(1);
    // Wall off the entire column between the two footprints.
    w.terrain.setBlocked(
      Array.from({ length: H }, (_, i) => ({ x: 15, y: i })),
      true,
    );
    run(w.sim, CYCLE);
    expect(w.network().links.a.length).toBe(0);
    // cap 20000 is still unfilled -> keeps demanding, now unreachable.
    expect(w.inspect(2)?.slots[0]?.unmet).toBe('disconnected');
  });

  it('mirrored two-faction symmetry', () => {
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE), faction: 1 },
        { parts: nodeParts(30, 4, { connect: 400, service: 30, vehicles: 8 }), faction: 1 },
        {
          parts: consumerParts(50, 4, storeInit([demandSlot(ENERGY, 20000, CARGO_CONSTRUCTION)])),
          faction: 1,
        },
        { parts: nodeParts(75, 4, WAREHOUSE), faction: 2 },
        { parts: nodeParts(49, 4, { connect: 400, service: 30, vehicles: 8 }), faction: 2 },
        {
          parts: consumerParts(29, 4, storeInit([demandSlot(ENERGY, 20000, CARGO_CONSTRUCTION)])),
          faction: 2,
        },
      ],
      starts: [
        { faction: F1, stock: new Map([[ENERGY, 100]]) },
        { faction: toFactionId(2), stock: new Map([[ENERGY, 100]]) },
      ],
    });
    run(w.sim, CYCLE);
    const n1 = w.network(1);
    const n2 = w.network(2);
    expect(n1.nodes.handles.length).toBe(n2.nodes.handles.length);
    expect(n1.links.a.length).toBe(n2.links.a.length);
    expect(w.inspect(2)?.slots[0]?.amount).toBe(w.inspect(5, 2)?.slots[0]?.amount);
  });

  it('blackout stops the mover dead even under a +50000 rate_bp speed buff', () => {
    expect(EnergyLowModifier.op).toBe('mult_bp');
    expect(EnergyEmptyModifier.op).toBe('mult_bp');
    expect(PowerOutModifier.op).toBe('mult_bp');

    const posProbe = (handles: readonly EntityHandle[]): SimModule => ({
      id: 'frontline_td:test.pos_probe',
      install(builder) {
        builder.probe('frontline_td:test.mover_x', (ctx) => {
          const id = ctx.resolve(handles[1] ?? (0 as EntityHandle));
          return id === null ? 0 : (ctx.read(Position).x[id] ?? 0);
        });
      },
    });
    const wBase = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: moverParts(6, 6, storeInit([{ cargo: ENERGY, cap: 60000, amt: 60000, cls: 0 }])) },
      ],
      factionModifiers: new Map([
        [
          1,
          [
            {
              stat: MoveSpeed.id,
              op: 'rate_bp',
              value: 50000,
              source: 'frontline_td:test.speed_buff',
            },
          ],
        ],
      ]),
    });
    wBase.modules.push(posProbe(wBase.handles));
    wBase.open();

    const wEmpty = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: moverParts(6, 6, storeInit([{ cargo: ENERGY, cap: 60000, amt: 0, cls: 0 }])) },
      ],
      factionModifiers: new Map([
        [
          1,
          [
            {
              stat: MoveSpeed.id,
              op: 'rate_bp',
              value: 50000,
              source: 'frontline_td:test.speed_buff',
            },
          ],
        ],
      ]),
    });
    wEmpty.modules.push(posProbe(wEmpty.handles));
    wEmpty.open();

    run(wBase.sim, CYCLE);
    run(wEmpty.sim, CYCLE);
    const outEmpty = wEmpty.sim.inspect(F1, wEmpty.handles[1] ?? (0 as EntityHandle));
    expect(outEmpty?.modifiers.find((m) => m.source === EnergyEmptyModifier.id)?.op).toBe(
      'mult_bp',
    );

    wBase.sim.submit({
      tick: toTick(wBase.sim.tick + 1),
      issuer: F1,
      type: MoveCommand.type,
      payload: { units: [wBase.handles[1] ?? (0 as EntityHandle)], x: 40, y: 6 },
    });
    wEmpty.sim.submit({
      tick: toTick(wEmpty.sim.tick + 1),
      issuer: F1,
      type: MoveCommand.type,
      payload: { units: [wEmpty.handles[1] ?? (0 as EntityHandle)], x: 40, y: 6 },
    });
    const startXBase = wBase.sim.probes()['frontline_td:test.mover_x'] ?? 0;
    const startXEmpty = wEmpty.sim.probes()['frontline_td:test.mover_x'] ?? 0;
    run(wBase.sim, 10);
    run(wEmpty.sim, 10);
    const distBase = (wBase.sim.probes()['frontline_td:test.mover_x'] ?? 0) - startXBase;
    const distEmpty = (wEmpty.sim.probes()['frontline_td:test.mover_x'] ?? 0) - startXEmpty;
    // The same +50000 rate_bp buff is on both worlds: the buffed mover walks,
    // the empty one does not move at all (mult_bp -10000 zeroes the product).
    expect(distBase).toBeGreaterThan(1.0);
    expect(distEmpty).toBe(0);
  });

  it('LogisticsLoad scales vehicleLoadMilli per faction', () => {
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE), faction: 1 },
        { parts: nodeParts(30, 4, { connect: 400, service: 30, vehicles: 8 }), faction: 1 },
        {
          parts: consumerParts(50, 4, storeInit([demandSlot(ENERGY, 20000, CARGO_CONSTRUCTION)])),
          faction: 1,
        },
        { parts: nodeParts(75, 4, WAREHOUSE), faction: 2 },
        { parts: nodeParts(49, 4, { connect: 400, service: 30, vehicles: 8 }), faction: 2 },
        {
          parts: consumerParts(29, 4, storeInit([demandSlot(ENERGY, 20000, CARGO_CONSTRUCTION)])),
          faction: 2,
        },
      ],
      starts: [
        { faction: F1, stock: new Map([[ENERGY, 100]]) },
        { faction: toFactionId(2), stock: new Map([[ENERGY, 100]]) },
      ],
      factionModifiers: new Map([
        [
          1,
          [
            {
              stat: LogisticsLoad.id,
              op: 'rate_bp',
              value: 10000,
              source: 'frontline_td:test.load_boost',
            },
          ],
        ],
      ]),
    });
    run(w.sim, CYCLE);
    // Faction 1 (+10000 rate_bp -> 2x load): 10000 milli/cycle vs baseline 5000 milli/cycle.
    expect(w.inspect(2, 1)?.slots[0]?.amount).toBe(10000);
    expect(w.inspect(5, 2)?.slots[0]?.amount).toBe(5000);
  });

  it('SupplyUpkeep scales negative drain via hyperbolic curve without altering positive generation', () => {
    const mk = (rateBp: number) =>
      makeWorld({
        rows: FLAT,
        entities: [
          { parts: nodeParts(4, 4, WAREHOUSE) },
          {
            parts: consumerParts(
              6,
              4,
              storeInit([
                { cargo: ENERGY, cap: 10000, amt: 10000, cls: 0, rate: -1000 },
                {
                  cargo: ENERGY,
                  cap: 10000,
                  amt: 0,
                  cls: CARGO_RESERVE,
                  flags: SLOT_EXPORT,
                  rate: 2000,
                },
              ]),
            ),
          },
        ],
        ...(rateBp === 0
          ? {}
          : {
              factionModifiers: new Map([
                [
                  1,
                  [
                    {
                      stat: SupplyUpkeep.id,
                      op: 'rate_bp',
                      value: rateBp,
                      source: 'frontline_td:test.upkeep',
                    },
                  ],
                ],
              ]),
            }),
      });

    // -5000 rate_bp on hyperbolic(cap=20000, half=10000) => 6000 bp => drain 600.
    const reduced = mk(-5000);
    run(reduced.sim, CYCLE);
    expect(reduced.inspect(1)?.slots[0]?.amount).toBe(9400);
    expect(reduced.network().stock[ENERGY]).toBe(2000);

    // +10000 rate_bp on hyperbolic(cap=20000, half=10000) => 20000 bp => drain 2000.
    const increased = mk(10000);
    run(increased.sim, CYCLE);
    expect(increased.inspect(1)?.slots[0]?.amount).toBe(8000);
    expect(increased.network().stock[ENERGY]).toBe(2000);
  });

  it('CargoCapacity epoch sync updates capacities, clamps amounts, skips baseCap=0 slots, and survives save/restore', () => {
    const depot = DB.structures.byId('frontline_td:supply_depot');
    if (depot === undefined) {
      throw new Error('supply_depot missing');
    }
    let domainW!: ModifierDomainWriter;
    let pendingRateBp: number | null = null;
    const setEpochMod = (rateBp: number) => {
      pendingRateBp = rateBp;
    };
    const exportParts = [
      [Position, { x: 12.5, y: 4.5 }] as const,
      [CargoStore, exportStoreInit([{ cargo: ENERGY, milli: 12000 }], 0)] as const,
    ];
    const w = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: moverParts(6, 4, storeInit([{ cargo: ENERGY, cap: 60000, amt: 60000, cls: 0 }])) },
        { parts: [...structureParts(depot, 20, 4, 'site', 0, 5000), [UnderConstruction]] },
        { parts: exportParts },
        {
          parts: roadSegmentParts(
            { cost: [{ cargo: ENERGY, milli: 8000 }], node: 0, lastMile: 0 },
            0,
          ),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 1000]]) }],
    });
    w.modules.push({
      id: 'frontline_td:test.cap_domain',
      install(builder) {
        domainW = builder.claimModifierDomain('frontline_td:test.cap_domain');
        builder.system({
          id: 'frontline_td:test.cap_domain_apply',
          phase: 'command',
          run(ctx) {
            if (pendingRateBp !== null) {
              ctx.setModifierDomain(domainW, F1, [
                {
                  stat: CargoCapacity.id,
                  op: 'rate_bp',
                  value: pendingRateBp,
                  source: 'frontline_td:test.cap_boost',
                },
              ]);
              pendingRateBp = null;
            }
          },
        });
        builder.probe('frontline_td:test.site_base0', (ctx) => {
          const id = ctx.resolve(w.handles[2] ?? (0 as EntityHandle));
          return id === null ? -1 : (ctx.read(CargoStore).baseCap0[id] ?? -1);
        });
        builder.probe('frontline_td:test.export_base0', (ctx) => {
          const id = ctx.resolve(w.handles[3] ?? (0 as EntityHandle));
          return id === null ? -1 : (ctx.read(CargoStore).baseCap0[id] ?? -1);
        });
        builder.probe('frontline_td:test.road_base0', (ctx) => {
          const id = ctx.resolve(w.handles[4] ?? (0 as EntityHandle));
          return id === null ? -1 : (ctx.read(CargoStore).baseCap0[id] ?? -1);
        });
      },
    });
    w.open();
    run(w.sim, 2);

    // Site costScaleBp = 5000 scaled depot build cost to half.
    const probes = w.sim.probes();
    const siteCap0 = w.inspect(2)?.slots[0]?.capacity;
    expect(probes['frontline_td:test.site_base0']).toBe(0);
    expect(siteCap0).toBe(Math.floor(((depot.build?.cost[0]?.milli ?? 0) * 5000) / 10000));
    expect(probes['frontline_td:test.export_base0']).toBe(0);
    expect(probes['frontline_td:test.road_base0']).toBe(0);

    // Expand CargoCapacity by +50% -> unit battery grows 60000 -> 90000 and refills on next cycle.
    setEpochMod(5000);
    run(w.sim, CYCLE);
    expect(w.inspect(1)?.slots[0]?.capacity).toBe(90000);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(90000);
    // Site, salvage export, and road segment slots with baseCap=0 are immune.
    expect(w.inspect(2)?.slots[0]?.capacity).toBe(siteCap0);
    expect(w.inspect(3)?.slots[0]?.capacity).toBe(12000);
    expect(w.inspect(4)?.slots[0]?.capacity).toBe(8000);

    // Shrink CargoCapacity to 50% -> unit battery shrinks 60000 -> 30000 and clamps amt to 30000.
    setEpochMod(-5000);
    run(w.sim, 2);
    expect(w.inspect(1)?.slots[0]?.capacity).toBe(30000);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(30000);

    // Save / restore preserves exact capacities and deterministic hash.
    const saved = w.sim.serialize();
    const b = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: moverParts(6, 4, storeInit([{ cargo: ENERGY, cap: 60000, amt: 60000, cls: 0 }])) },
        { parts: [...structureParts(depot, 20, 4, 'site', 0, 5000), [UnderConstruction]] },
        { parts: exportParts },
        {
          parts: roadSegmentParts(
            { cost: [{ cargo: ENERGY, milli: 8000 }], node: 0, lastMile: 0 },
            0,
          ),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 1000]]) }],
    });
    b.modules.push({
      id: 'frontline_td:test.cap_domain',
      install(builder) {
        builder.claimModifierDomain('frontline_td:test.cap_domain');
        builder.system({ id: 'frontline_td:test.cap_domain_apply', phase: 'command', run() {} });
      },
    });
    const restored = restoreSimulation(b.config, b.modules, saved);
    b.attach(restored);
    b.handles.push(...w.handles);
    run(w.sim, CYCLE);
    run(restored, CYCLE);
    expect(restored.hash()).toBe(w.sim.hash());
    expect(b.inspect(1)?.slots[0]?.capacity).toBe(30000);
    expect(b.inspect(2)?.slots[0]?.capacity).toBe(siteCap0);
  });

  it('CargoCapacity clamps at 2_000_000_000, syncs mid-match spawns & entity modifiers, and clears unmet on shrink', () => {
    expect(evaluateStat(CargoCapacity, 1_000_000, 0, 0, [50_000_000])).toBe(2_000_000_000);

    const TestCapEntityMod = defineModifier(
      'frontline_td:test.cargo_cap_entity',
      CargoCapacity,
      'rate_bp',
    );
    const w = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        {
          parts: consumerParts(
            10,
            4,
            storeInit([{ cargo: ENERGY, cap: 60000, amt: 30000, cls: CARGO_CONSTRUCTION }]),
          ),
        },
      ],
      factionModifiers: new Map([
        [
          1,
          [
            {
              stat: CargoCapacity.id,
              op: 'rate_bp',
              value: 5000,
              source: 'frontline_td:test.initial_cap_boost',
            },
          ],
        ],
      ]),
    });

    let domainW!: ModifierDomainWriter;
    let pendingRateBp: number | null = null;
    w.modules.push({
      id: 'frontline_td:test.mid_spawn_and_shrink',
      install(builder) {
        domainW = builder.claimModifierDomain('frontline_td:test.mid_spawn_domain');
        const entModW = builder.claimWriter(TestCapEntityMod);
        builder.system({
          id: 'frontline_td:test.mid_spawn_sys',
          phase: 'command',
          run(ctx) {
            if (pendingRateBp !== null) {
              ctx.setModifierDomain(domainW, F1, [
                {
                  stat: CargoCapacity.id,
                  op: 'rate_bp',
                  value: pendingRateBp,
                  source: 'frontline_td:test.shrink_mod',
                },
              ]);
              pendingRateBp = null;
            }
            if (ctx.tick === 3) {
              w.handles.push(
                ctx.spawn([
                  [Faction, { id: 1 }],
                  [InWorld],
                  ...moverParts(
                    8,
                    4,
                    storeInit([{ cargo: ENERGY, cap: 60000, amt: 60000, cls: 0 }]),
                  ),
                ]),
              );
            }
            if (ctx.tick === 6 && w.handles[2] !== undefined) {
              ctx.addComponent(entModW, w.handles[2], { value: 5000 });
            }
          },
        });
        builder.probe('frontline_td:test.consumer_since0', (ctx) => {
          const id = ctx.resolve(w.handles[1] ?? (0 as EntityHandle));
          return id === null ? -1 : (ctx.read(CargoStore).since0[id] ?? -1);
        });
      },
    });
    w.open();

    // Step 4 (ctx.tick=3) spawns handle 2 at tick end; step 5 (ctx.tick=4) is its first live tick.
    run(w.sim, 5);
    expect(w.handles).toHaveLength(3);
    expect(w.inspect(2)?.slots[0]?.capacity).toBe(90000);

    // Step 7 (ctx.tick=6) attaches entity-level CargoCapacity modifier; step 8 syncs without epoch bump.
    run(w.sim, 3);
    expect(w.inspect(2)?.slots[0]?.capacity).toBe(120000);

    // Step 21 (ctx.tick=20) runs cycle allocation so consumer (cap 90000, amt 30000) gets unmet='no_stock'.
    run(w.sim, CYCLE + 1 - 8);
    expect(w.inspect(1)?.slots[0]?.capacity).toBe(90000);
    expect(w.inspect(1)?.slots[0]?.unmet).toBe('no_stock');
    expect(w.sim.probes()['frontline_td:test.consumer_since0']).toBeGreaterThan(0);

    // Apply -10000 rate_bp (net -5000 -> 30000 <= amt 30000) to shrink consumer slot to full.
    pendingRateBp = -10000;
    run(w.sim, 2);
    expect(w.inspect(1)?.slots[0]?.capacity).toBe(30000);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(30000);
    expect(w.inspect(1)?.slots[0]?.unmet).toBe('none');
    expect(w.sim.probes()['frontline_td:test.consumer_since0']).toBe(0);

    // Save + restore reproduces exact capacities (including entity-scoped modifier) and hash.
    const saved = w.sim.serialize();
    const b = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        {
          parts: consumerParts(
            10,
            4,
            storeInit([{ cargo: ENERGY, cap: 60000, amt: 30000, cls: CARGO_CONSTRUCTION }]),
          ),
        },
      ],
      factionModifiers: new Map([
        [
          1,
          [
            {
              stat: CargoCapacity.id,
              op: 'rate_bp',
              value: 5000,
              source: 'frontline_td:test.initial_cap_boost',
            },
          ],
        ],
      ]),
    });
    b.modules.push({
      id: 'frontline_td:test.mid_spawn_and_shrink',
      install(builder) {
        builder.claimModifierDomain('frontline_td:test.mid_spawn_domain');
        builder.claimWriter(TestCapEntityMod);
        builder.system({ id: 'frontline_td:test.mid_spawn_sys', phase: 'command', run() {} });
      },
    });
    const restored = restoreSimulation(b.config, b.modules, saved);
    b.attach(restored);
    b.handles.push(...w.handles);
    run(w.sim, CYCLE);
    run(restored, CYCLE);
    expect(restored.hash()).toBe(w.sim.hash());
    expect(b.inspect(1)?.slots[0]?.capacity).toBe(30000);
    expect(b.inspect(2)?.slots[0]?.capacity).toBe(60000);
  });

  it('mid-match CargoCapacity buff conserves stored cargo amt after clearing SLOT_SPAWN_FILLED', () => {
    const robot = DB.units.byId('frontline_td:robot');
    if (robot === undefined) {
      throw new Error('robot missing');
    }
    let domainW!: ModifierDomainWriter;
    let pendingRateBp: number | null = null;
    const w = buildWorld({
      rows: FLAT,
      entities: [{ parts: [[Position, { x: 6.5, y: 4.5 }], ...unitParts(robot)] }],
    });
    w.modules.push({
      id: 'frontline_td:test.conserve_domain',
      install(builder) {
        domainW = builder.claimModifierDomain('frontline_td:test.conserve_domain');
        builder.system({
          id: 'frontline_td:test.conserve_apply',
          phase: 'command',
          run(ctx) {
            if (pendingRateBp !== null) {
              ctx.setModifierDomain(domainW, F1, [
                {
                  stat: CargoCapacity.id,
                  op: 'rate_bp',
                  value: pendingRateBp,
                  source: 'frontline_td:test.mid_cap_boost',
                },
              ]);
              pendingRateBp = null;
            }
          },
        });
      },
    });
    w.open();
    // Pre-tick-0 onAfterStructural already synced and cleared SLOT_SPAWN_FILLED.
    expect(w.inspect(0)?.slots[0]?.capacity).toBe(60000);
    expect(w.inspect(0)?.slots[0]?.amount).toBe(60000);

    // Apply +50% CargoCapacity mid-match (before next logistics cycle):
    // tick 0 already ran one cycle's -50 upkeep drain (60000 -> 59950),
    // and mid-match capacity expansion conserves amt at 59950 rather than refilling to 90000.
    pendingRateBp = 5000;
    run(w.sim, 2);
    expect(w.inspect(0)?.slots[0]?.capacity).toBe(90000);
    expect(w.inspect(0)?.slots[0]?.amount).toBe(59950);
  });

  it('bindStat scopes CargoCapacity, LogisticsLoad, and SupplyUpkeep in ctx.modifiersOf', () => {
    const depot = DB.structures.byId('frontline_td:supply_depot');
    const robot = DB.units.byId('frontline_td:robot');
    if (depot === undefined || robot === undefined) {
      throw new Error('content missing');
    }
    const w = makeWorld({
      rows: FLAT,
      entities: [
        // 0: operational warehouse node (vehicles=12, no baseCap>0 slots, no negative rate).
        { parts: nodeParts(4, 4, WAREHOUSE) },
        // 1: operational consumer with positive-cap, non-draining slot (CargoCapacity only).
        {
          parts: consumerParts(
            8,
            4,
            storeInit([{ cargo: ENERGY, cap: 20000, amt: 20000, cls: CARGO_PRODUCTION }]),
          ),
        },
        // 2: under-construction depot site (baseCap=0, UnderConstruction -> none of the 3).
        { parts: [...structureParts(depot, 14, 4, 'site', 0), [UnderConstruction]] },
        // 3: robot with draining lifeline battery (CargoCapacity + SupplyUpkeep, no LogisticsLoad).
        { parts: [[Position, { x: 10.5, y: 4.5 }], ...unitParts(robot)] },
      ],
      factionModifiers: new Map([
        [
          1,
          [
            {
              stat: CargoCapacity.id,
              op: 'rate_bp',
              value: 2000,
              source: 'frontline_td:test.cap',
            },
            {
              stat: LogisticsLoad.id,
              op: 'rate_bp',
              value: 2000,
              source: 'frontline_td:test.load',
            },
            {
              stat: SupplyUpkeep.id,
              op: 'rate_bp',
              value: -2000,
              source: 'frontline_td:test.upkeep',
            },
          ],
        ],
      ]),
    });

    const statsOf = (idx: number) =>
      new Set(
        (w.sim.inspect(F1, w.handles[idx] as EntityHandle)?.modifiers ?? []).map((m) => m.stat),
      );

    expect([...statsOf(0)].sort()).toEqual([LogisticsLoad.id]);
    expect([...statsOf(1)].sort()).toEqual([CargoCapacity.id]);
    expect([...statsOf(2)].sort()).toEqual([]);
    expect([...statsOf(3)].sort()).toEqual([CargoCapacity.id, SupplyUpkeep.id].sort());
  });

  it('scales LogisticsLoad per node using SubjectTags (station-tagged relay vs untagged depot)', () => {
    // Two independent routes from warehouse (x=4):
    // Upper route (y=4): station relay at x=30 (tagged frontline_td:station) -> consumer A at x=50.
    // Lower route (y=24): depot relay at x=30 (tagged frontline_td:supply_depot) -> consumer B at x=50.
    // Relay pays for the relay->consumer link (or last-mile from relay to consumer);
    // only the station-tagged node gets +10000 rate_bp LogisticsLoad (2x carried per cycle).
    const stationMod = {
      stat: LogisticsLoad.id,
      op: 'rate_bp' as const,
      value: 10000,
      source: 'frontline_td:test.station_load',
      tags: ['frontline_td:station'],
    };
    const w = buildWorld({
      rows: FLAT,
      entities: [
        // 0: high-vehicle warehouse so trunk links never bottleneck; relays pay last mile.
        { parts: nodeParts(4, 18, { connect: 600, service: 4, vehicles: 100, warehouse: true }) },
        // 1: consumer A at (35, 2) covered ONLY by station relay at (15, 2) (lastMile = 200).
        {
          parts: consumerParts(35, 2, storeInit([demandSlot(ENERGY, 20000, CARGO_CONSTRUCTION)])),
        },
        // 2: consumer B at (35, 35) covered ONLY by depot relay at (15, 35) (lastMile = 200).
        {
          parts: consumerParts(35, 35, storeInit([demandSlot(ENERGY, 20000, CARGO_CONSTRUCTION)])),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 200]]) }],
      factionModifiers: new Map([[1, [stationMod]]]),
    });
    w.modules.push({
      id: 'frontline_td:test.tag_relays',
      install(builder) {
        builder.onStart((ctx) => {
          ctx.spawn([
            [Faction, { id: 1 }],
            [InWorld],
            [SubjectTags, { id: ctx.internTags(['frontline_td:station']) }],
            ...nodeParts(15, 2, { connect: 400, service: 22, vehicles: 4 }),
          ]);
          ctx.spawn([
            [Faction, { id: 1 }],
            [InWorld],
            [SubjectTags, { id: ctx.internTags(['frontline_td:supply_depot']) }],
            ...nodeParts(15, 35, { connect: 400, service: 22, vehicles: 4 }),
          ]);
        });
      },
    });
    w.open();
    run(w.sim, CYCLE);
    // Station-tagged relay delivers 2x (5000 milli) vs untagged depot (2500 milli).
    expect(w.inspect(1)?.slots[0]?.amount).toBe(5000);
    expect(w.inspect(2)?.slots[0]?.amount).toBe(2500);
  });

  it('clamps LogisticsLoad, SupplyUpkeep, siteStoreInit, exportStoreInit, and networkSnapshot Int32Array fields', () => {
    expect(MAX_CARGO_MILLI).toBe(2_000_000_000);
    expect(LogisticsLoad.max).toBe(10_000_000);
    expect(SupplyUpkeep.max).toBe(MAX_CARGO_MILLI);
    expect(evaluateStat(LogisticsLoad, 5000, 0, 50_000_000, [])).toBe(10_000_000);
    expect(evaluateStat(SupplyUpkeep, 1_500_000_000, 0, 10_000, [])).toBe(MAX_CARGO_MILLI);

    const depot = DB.structures.byId('frontline_td:supply_depot');
    if (depot === undefined || depot.build === undefined) {
      throw new Error('supply_depot missing');
    }
    const hugeCostDepot = {
      ...depot,
      build: {
        ...depot.build,
        cost: [{ cargo: ENERGY, milli: 50_000_000 }],
      },
    };
    const hugeSite = structureParts(hugeCostDepot, 10, 10, 'site', 0, 1_000_000);
    const siteStore = hugeSite.find(([ref]) => ref.id === CargoStore.id)?.[1] as Record<
      string,
      number
    >;
    expect(siteStore['cap0']).toBe(MAX_CARGO_MILLI);

    const hugeExport = exportStoreInit(
      [
        { cargo: ENERGY, milli: 3_500_000_000 },
        { cargo: ENERGY, milli: -500 },
      ],
      0,
    );
    expect(hugeExport['cap0']).toBe(MAX_CARGO_MILLI);
    expect(hugeExport['amt0']).toBe(MAX_CARGO_MILLI);
    expect(hugeExport['cap1']).toBe(0);
    expect(hugeExport['amt1']).toBe(0);

    // High-vehicle + max LogisticsLoad link quota > 2.14e9 must clamp at MAX_CARGO_MILLI in Int32Array.
    const w = makeWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, { connect: 600, service: 10, vehicles: 500, warehouse: true }) },
        { parts: nodeParts(10, 4, { connect: 600, service: 10, vehicles: 500 }) },
      ],
      factionModifiers: new Map([
        [
          1,
          [
            {
              stat: LogisticsLoad.id,
              op: 'add',
              value: 10_000_000,
              source: 'frontline_td:test.max_load',
            },
          ],
        ],
      ]),
    });
    run(w.sim, CYCLE);
    const net = w.network();
    expect(net.links.quotaOut[0]).toBe(MAX_CARGO_MILLI);
    expect(net.links.quotaIn[0]).toBe(MAX_CARGO_MILLI);
  });

  it('converts completed SiteStore immediately in onAfterStructural without 1-tick lag', () => {
    const depot = DB.structures.byId('frontline_td:supply_depot');
    if (depot === undefined) {
      throw new Error('supply_depot missing');
    }
    const w = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: [...structureParts(depot, 30, 4, 'site', 0), [UnderConstruction]] },
      ],
      factionModifiers: new Map([
        [
          1,
          [
            {
              stat: CargoCapacity.id,
              op: 'rate_bp',
              value: 5000,
              source: 'frontline_td:test.depot_cap',
            },
          ],
        ],
      ]),
    });
    w.modules.push({
      id: 'frontline_td:test.uc_complete',
      install(builder) {
        const ucW = builder.claimWriter(UnderConstruction);
        builder.system({
          id: 'frontline_td:test.uc_complete.sys',
          phase: 'construction',
          run(ctx) {
            if (ctx.tick === 2) {
              ctx.removeComponent(ucW, w.handles[1] ?? (0 as EntityHandle));
            }
          },
        });
        builder.probe('frontline_td:test.has_site', (ctx) => {
          const id = ctx.resolve(w.handles[1] ?? (0 as EntityHandle));
          return id !== null && ctx.has(SiteStore, id) ? 1 : 0;
        });
      },
    });
    w.open();
    // Tick 0, 1: still under construction.
    run(w.sim, 2);
    expect(w.inspect(1)?.slots[0]?.site).toBe(true);

    // Tick 2: UnderConstruction removed in phase 'construction'; onAfterStructural
    // converts CargoStore immediately before tick 3's logistics phase runs!
    run(w.sim, 1);
    const immediate = w.inspect(1);
    expect(immediate?.slots).toHaveLength(2);
    expect(immediate?.slots[0]?.site).toBe(false);
    expect(immediate?.slots[0]?.class).toBe('reserve');
    expect(immediate?.slots[0]?.capacity).toBe(150_000);
    expect(immediate?.slots[0]?.amount).toBe(0);
    expect(w.sim.probes()['frontline_td:test.has_site']).toBe(1);

    // Tick 3: logistics.resolve removes the SiteStore marker while preserving slots.
    run(w.sim, 1);
    expect(w.sim.probes()['frontline_td:test.has_site']).toBe(0);
    expect(w.inspect(1)?.slots[0]?.capacity).toBe(150_000);
  });

  it('hydrates env.topos lazily after restoreSimulation and isolates mid-cycle resupplyCovered queries', () => {
    const opts = {
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: nodeParts(20, 4, { connect: 400, service: 12, vehicles: 8 }) },
        { parts: consumerParts(24, 4, storeInit([demandSlot(ENERGY, 5000, CARGO_CONSTRUCTION)])) },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 100]]) }],
    };
    const a = makeWorld(opts);
    run(a.sim, CYCLE + 5);
    const saved = a.sim.serialize();

    const b = buildWorld(opts);
    let restoredLink: LinkPath | null = null;
    b.modules.push({
      id: 'frontline_td:test.link_probe',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.link_probe.sys',
          phase: 'orders',
          run(ctx: SystemContext) {
            if (restoredLink === null) {
              restoredLink = b.logistics.linkPath(
                ctx,
                F1,
                Number(b.handles[0]),
                Number(b.handles[1]),
              );
            }
          },
        });
      },
    });
    const restored = restoreSimulation(b.config, b.modules, saved);
    b.attach(restored);
    b.handles.push(...a.handles);

    // Immediately after restore (0 steps): networkSnapshot and inspectLogistics
    // hydrate topologies in memory without perturbing changedLayers().
    const netBefore = b.network();
    expect(netBefore.nodes.handles.length).toBe(2);
    expect(netBefore.links.a.length).toBe(1);
    expect(b.inspect(2)?.attachedNode).toBe(Number(b.handles[1]));
    expect(restored.changedLayers()).toEqual([]);

    // Stepping once verifies linkPath works mid-cycle right after restore.
    run(restored, 1);
    expect(restoredLink).not.toBeNull();

    // Mid-cycle node spawn + resupplyCovered query must see the new node's coverage
    // via queryTopos WITHOUT drifting env.topos / networkSnapshot link counts!
    let midCycleCovered = false;
    const mid = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        { parts: nodeParts(20, 4, { connect: 400, service: 12, vehicles: 8 }) },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 100]]) }],
    });
    mid.modules.push({
      id: 'frontline_td:test.mid_cycle_query',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.mid_cycle_query.spawn',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 3) {
              ctx.spawn([
                [Faction, { id: 1 }],
                [InWorld],
                ...nodeParts(48, 4, { connect: 400, service: 12, vehicles: 8 }),
              ]);
            }
          },
        });
        builder.system({
          id: 'frontline_td:test.mid_cycle_query.check',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 4) {
              midCycleCovered = mid.logistics.resupplyCovered(ctx, F1, 56.5, 4.5);
            }
          },
        });
      },
    });
    mid.open();
    run(mid.sim, 5);
    expect(midCycleCovered).toBe(true);
    // Cycle-aligned env.topos still has 2 nodes / 1 link matching state.quotaOut (no drift).
    expect(mid.network().nodes.handles.length).toBe(2);
    expect(mid.network().links.a.length).toBe(1);

    // At next cycle boundary, logistics.allocate rebuilds env.topos cleanly.
    run(mid.sim, CYCLE);
    expect(mid.network().nodes.handles.length).toBe(3);
    expect(mid.network().links.a.length).toBe(2);
  });

  it('readLiveSlot clamps amt against live CargoCapacity when baseCap > 0 and falls back cleanly otherwise', () => {
    let shrunk: { cap: number; amt: number } | null = null;
    let floorClamped: { cap: number; amt: number } | null = null;
    let siteRaw: { cap: number; amt: number } | null = null;
    const w = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, WAREHOUSE) },
        {
          parts: consumerParts(
            10,
            4,
            storeInit([{ cargo: ENERGY, cap: 60000, amt: 50000, cls: CARGO_CONSTRUCTION }]),
          ),
        },
        {
          parts: consumerParts(
            14,
            4,
            storeInit([{ cargo: ENERGY, cap: 5, amt: 100, cls: CARGO_CONSTRUCTION }]),
          ),
        },
        {
          parts: consumerParts(
            18,
            4,
            storeInit([{ cargo: ENERGY, cap: 0, amt: 4000, cls: CARGO_CONSTRUCTION }]),
          ),
        },
      ],
      factionModifiers: new Map([
        [
          1,
          [
            {
              stat: CargoCapacity.id,
              op: 'mult_bp',
              value: -8000,
              source: 'test:read_live_slot',
              tags: [],
              visibility: 'faction',
            },
          ],
        ],
      ]),
    });
    w.modules.push({
      id: 'frontline_td:test.read_live_slot_probe',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.read_live_slot_probe.run',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 0) {
              const store = ctx.read(CargoStore);
              const eid1 = ctx.resolve(w.handles[1] ?? (0 as EntityHandle));
              const eid2 = ctx.resolve(w.handles[2] ?? (0 as EntityHandle));
              const eid3 = ctx.resolve(w.handles[3] ?? (0 as EntityHandle));
              if (eid1 !== null && eid2 !== null && eid3 !== null) {
                shrunk = readLiveSlot(ctx, store, 0, eid1);
                floorClamped = readLiveSlot(ctx, store, 0, eid2);
                siteRaw = readLiveSlot(ctx, store, 0, eid3);
              }
            }
          },
        });
      },
    });
    w.open();
    run(w.sim, 1);
    expect(shrunk).toEqual({ cap: 12000, amt: 12000 });
    expect(floorClamped).toEqual({ cap: 1, amt: 1 });
    expect(siteRaw).toEqual({ cap: 0, amt: 4000 });
  });
});
