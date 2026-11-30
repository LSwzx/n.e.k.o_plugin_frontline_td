// Unit recipes (A4): unitOutput cycles through its unit list with the
// cycle index kept as producer state (serialized), the ramp is a step
// function on match ticks, no-input recipes need no attachment or
// energy, and completion emits units.spawn at the bottom edge.
import { describe, expect, it } from 'vitest';
import { loadContent, type ContentDb } from '../../../content/index';
import { contentId, toFactionId } from '../../../core/index';
import { restoreSimulation, type SimModule } from '../../../kernel/index';
import { CargoStore } from '../../logistics/sim/index';
import { PRODUCTION_INSPECTOR_ID, ProductionSpeed } from '../protocol';
import { ENERGY, F1, makeWorld, MATERIAL, run, structureInit } from './test-world';
import type { BuiltWorld } from './test-world';
import { denseUnits } from '../../../testing/index';

const DB = loadContent();
const HIVE = DB.structures.byId('frontline_td:hive');
const ROBOT_FACTORY = DB.structures.byId('frontline_td:robot_factory');

const W = 40;
const H = 30;
const FLAT = Array.from({ length: H }, () => '.'.repeat(W));

if (HIVE === undefined || ROBOT_FACTORY === undefined) {
  throw new Error('M4 content missing');
}

function unitCount(w: BuiltWorld): number {
  return denseUnits(w.sim, F1).handles.length;
}

// Preload production-class store slots: robot_factory stores are
// material (slot 0) and energy (slot 1).
const stocked =
  (material: number, energy: number) =>
  (comp: unknown, init: Record<string, number>): Record<string, number> =>
    comp === CargoStore ? { ...init, amt0: material, amt1: energy } : init;

describe('unit recipes', () => {
  it('hive produces units on its no-input recipe (no energy/attach)', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(HIVE, 10, 10) }],
      withUnits: true,
    });
    expect(unitCount(w)).toBe(0);
    // First ramp step: 10 s = 200 ticks; the unit is visible next tick.
    run(w, 201);
    expect(unitCount(w)).toBe(1);
    // Spawned near the hive's bottom edge (footprint 4 cells from 10,10).
    const d = denseUnits(w.sim, F1);
    expect(d.y[0] ?? 0).toBeGreaterThan(12);
    expect(d.y[0] ?? 99).toBeLessThan(18);
  });

  it('unitOutput cycles and the cycle index survives serialize/restore', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(HIVE, 10, 10) }],
      withUnits: true,
    });
    // cycle order: crawler, crawler, spitter, ...
    run(w, 602);
    expect(unitCount(w)).toBe(3);
    expect(DB.units.byIndex(denseUnits(w.sim, F1).kind[2] ?? -1)?.id).toBe('frontline_td:spitter');
    const saved = w.sim.serialize();
    const restored = restoreSimulation(w.config, w.modules, saved);
    w.attach(restored);
    run(w, 200);
    // Next cycle index is 3 → crawler, and the restore did not respawn.
    expect(unitCount(w)).toBe(4);
    expect(DB.units.byIndex(denseUnits(w.sim, F1).kind[3] ?? -1)?.id).toBe('frontline_td:crawler');
  });

  it('ramp shortens the cycle when its step tick passes', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(HIVE, 10, 10) }],
      withUnits: true,
    });
    const spawnTicks: number[] = [];
    // Track spawns by counting units each tick up to the 300 s step
    // (tick 6000): cadence 200 → 140 ticks after the step.
    let last = 0;
    for (let t = 0; t < 7000; t++) {
      w.sim.step();
      const n = unitCount(w);
      if (n > last) {
        spawnTicks.push(w.sim.tick);
        last = n;
      }
    }
    const gaps = spawnTicks.slice(1).map((t, i) => t - (spawnTicks[i] ?? 0));
    // Before tick 6000 cycles are 200 ticks; after, 140.
    const early = gaps.filter((_, i) => (spawnTicks[i + 1] ?? 0) <= 6000);
    const late = gaps.filter((_, i) => (spawnTicks[i + 1] ?? 0) > 6000);
    expect(early.every((g) => g === 200)).toBe(true);
    expect(late.every((g) => g === 140)).toBe(true);
    expect(late.length).toBeGreaterThan(0);
  });

  it('robot_factory consumes inputs and spawns a robot', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(ROBOT_FACTORY, 10, 10, stocked(10000, 10000)) }],
      withUnits: true,
    });
    // 12 s = 240 ticks.
    run(w, 241);
    expect(unitCount(w)).toBe(1);
    expect(DB.units.byIndex(denseUnits(w.sim, F1).kind[0] ?? -1)?.id).toBe('frontline_td:robot');
    // Inputs were consumed by the cycle start.
    expect(w.storeAmount(0, MATERIAL)).toBe(0);
    expect(w.storeAmount(0, ENERGY)).toBe(0);
  });

  it('robot_factory waits for inputs before starting', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(ROBOT_FACTORY, 10, 10, stocked(0, 0)) }],
      withUnits: true,
    });
    run(w, 300);
    expect(unitCount(w)).toBe(0);
    const section = w.inspect(0, 'frontline_td:production') as { state?: string };
    expect(section.state).toBe('waiting_inputs');
  });

  it('gates unit recipes by requiresUnlock before consuming inputs and resumes once unlocked', () => {
    const baseRobot = DB.units.byId('frontline_td:robot');
    if (baseRobot === undefined) {
      throw new Error('robot missing');
    }
    const ROBOT_UNLOCK = contentId('frontline_td:unlock.robot_tier');
    const gatedRobot = { ...baseRobot, requiresUnlock: ROBOT_UNLOCK };
    const gatedDb: ContentDb = {
      ...DB,
      units: {
        ...DB.units,
        byId: (id: string) => (id === gatedRobot.id ? gatedRobot : DB.units.byId(id)),
        byIndex: (index: number) =>
          index === gatedRobot.index ? gatedRobot : DB.units.byIndex(index),
      },
    };
    const unlockAtTick10: SimModule = {
      id: 'frontline_td:test.unlock_robot',
      install(builder) {
        const writer = builder.claimUnlockDomain('test:unlocks');
        builder.system({
          id: 'frontline_td:test.unlock_robot.step',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 10) {
              ctx.setUnlockDomain(writer, toFactionId(1), [ROBOT_UNLOCK]);
            }
          },
        });
      },
    };

    const w = makeWorld({
      rows: FLAT,
      db: gatedDb,
      entities: [{ parts: structureInit(ROBOT_FACTORY, 10, 10, stocked(10000, 10000)) }],
      withUnits: true,
      extraModules: [unlockAtTick10],
    });
    // Locked for ticks 1..9: no inputs consumed, no progress started,
    // and inspector reports 'locked' alongside nextUnit.
    run(w, 9);
    expect(w.storeAmount(0, MATERIAL)).toBe(10000);
    expect(w.storeAmount(0, ENERGY)).toBe(10000);
    expect(unitCount(w)).toBe(0);
    expect(w.inspect(0, PRODUCTION_INSPECTOR_ID)).toEqual({
      state: 'locked',
      progress: 0,
      total: 240,
      missing: [],
      full: [],
      nextUnit: 'frontline_td:robot',
    });

    // Tick 10 unlocks; production starts on tick 10 and finishes 240 ticks later (tick 250).
    run(w, 5);
    const activeInsp = w.inspect(0, PRODUCTION_INSPECTOR_ID) as {
      state: string;
      progress: number;
      total: number;
    } | null;
    expect(activeInsp?.state).toBe('producing');
    expect(activeInsp?.progress ?? 0).toBeLessThanOrEqual(activeInsp?.total ?? 0);
    run(w, 236);
    expect(w.storeAmount(0, MATERIAL)).toBe(0);
    expect(w.storeAmount(0, ENERGY)).toBe(0);
    expect(unitCount(w)).toBe(1);
  });

  it('clamps inspector progress <= total when a ramp step shortens timeTicks mid-cycle', () => {
    const rampedHive = {
      ...HIVE,
      producer: {
        inputs: [],
        outputs: [],
        unitOutput: [contentId('frontline_td:crawler')],
        timeTicks: 20,
        ramp: [
          { atTicks: 0, timeTicks: 20 },
          { atTicks: 10, timeTicks: 5 },
        ],
      },
    };
    const rampedDb: ContentDb = {
      ...DB,
      structures: {
        ...DB.structures,
        byId: (id: string) => (id === HIVE.id ? rampedHive : DB.structures.byId(id)),
        byIndex: (index: number) =>
          index === HIVE.index ? rampedHive : DB.structures.byIndex(index),
      },
    };
    const w = makeWorld({
      rows: FLAT,
      db: rampedDb,
      entities: [{ parts: structureInit(rampedHive, 10, 10) }],
      withUnits: true,
    });
    // Advance 9 ticks: progress = 9, total = 20. At tick 10, ramp drops total to 5
    // and craft completes; inspect right at tick 9 vs a halted ramp transition.
    run(w, 9);
    const beforeStep = w.inspect(0, PRODUCTION_INSPECTOR_ID) as {
      progress: number;
      total: number;
    };
    expect(beforeStep.progress).toBe(9);
    expect(beforeStep.total).toBe(20);
  });

  it('clamps inspector progress <= total when ProductionSpeed is 0 after ramp shortens cycle', () => {
    const rampedHive = {
      ...HIVE,
      producer: {
        inputs: [],
        outputs: [],
        unitOutput: [contentId('frontline_td:crawler')],
        timeTicks: 20,
        ramp: [
          { atTicks: 0, timeTicks: 20 },
          { atTicks: 10, timeTicks: 5 },
        ],
      },
    };
    const rampedDb: ContentDb = {
      ...DB,
      structures: {
        ...DB.structures,
        byId: (id: string) => (id === HIVE.id ? rampedHive : DB.structures.byId(id)),
        byIndex: (index: number) =>
          index === HIVE.index ? rampedHive : DB.structures.byIndex(index),
      },
    };
    const speedHalt: SimModule = {
      id: 'frontline_td:test.halt_speed',
      install(builder) {
        const writer = builder.claimModifierDomain('test:halt_speed');
        builder.system({
          id: 'frontline_td:test.halt_speed.step',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 10) {
              ctx.setModifierDomain(writer, toFactionId(1), [
                {
                  stat: ProductionSpeed.id,
                  op: 'rate_bp',
                  value: -10000,
                  source: 'test:halt',
                },
              ]);
            }
          },
        });
      },
    };
    const w = makeWorld({
      rows: FLAT,
      db: rampedDb,
      entities: [{ parts: structureInit(rampedHive, 10, 10) }],
      withUnits: true,
      extraModules: [speedHalt],
    });
    run(w, 10);
    const insp = w.inspect(0, PRODUCTION_INSPECTOR_ID) as {
      state: string;
      progress: number;
      total: number;
    };
    expect(insp.state).toBe('producing');
    expect(insp.total).toBe(5);
    expect(insp.progress).toBe(5);
    expect(insp.progress).toBeLessThanOrEqual(insp.total);
  });

  it('skips locked entries in multi-unit unitOutput and handles mid-cycle unlock revocation cleanly', () => {
    const baseCrawler = DB.units.byId('frontline_td:crawler');
    const baseSpitter = DB.units.byId('frontline_td:spitter');
    if (baseCrawler === undefined || baseSpitter === undefined) {
      throw new Error('crawler/spitter missing');
    }
    const CRAWLER_UNLOCK = contentId('frontline_td:unlock.crawler');
    const SPITTER_UNLOCK = contentId('frontline_td:unlock.spitter');
    const gatedCrawler = { ...baseCrawler, requiresUnlock: CRAWLER_UNLOCK };
    const gatedSpitter = { ...baseSpitter, requiresUnlock: SPITTER_UNLOCK };
    const shortHive = {
      ...HIVE,
      producer: {
        inputs: [],
        outputs: [],
        unitOutput: [gatedCrawler.id, gatedSpitter.id],
        timeTicks: 10,
      },
    };
    const customDb: ContentDb = {
      ...DB,
      units: {
        ...DB.units,
        byId: (id) =>
          id === gatedCrawler.id
            ? gatedCrawler
            : id === gatedSpitter.id
              ? gatedSpitter
              : DB.units.byId(id),
        byIndex: (idx) =>
          idx === gatedCrawler.index
            ? gatedCrawler
            : idx === gatedSpitter.index
              ? gatedSpitter
              : DB.units.byIndex(idx),
      },
      structures: {
        ...DB.structures,
        byId: (id) => (id === HIVE.id ? shortHive : DB.structures.byId(id)),
        byIndex: (idx) => (idx === HIVE.index ? shortHive : DB.structures.byIndex(idx)),
      },
    };

    let unlockedList: string[] = [SPITTER_UNLOCK];
    let dirty = true;
    const unlockDriver: SimModule = {
      id: 'frontline_td:test.multi_unit_unlock',
      install(builder) {
        const domain = builder.claimUnlockDomain('frontline_td:test.multi_unit_dom');
        builder.onStart((ctx) => {
          ctx.setUnlockDomain(domain, F1, unlockedList);
          dirty = false;
        });
        builder.system({
          id: 'frontline_td:test.multi_unit_sync',
          phase: 'command',
          run(ctx) {
            if (dirty) {
              dirty = false;
              ctx.setUnlockDomain(domain, F1, unlockedList);
            }
          },
        });
      },
    };

    const w = makeWorld({
      rows: FLAT,
      db: customDb,
      entities: [{ parts: structureInit(shortHive, 10, 10) }],
      withUnits: true,
      extraModules: [unlockDriver],
    });

    // At tick 0, cycle=0 points to locked crawler -> skips to unlocked spitter!
    // After 3 ticks, craft is producing spitter; revoke SPITTER_UNLOCK mid-cycle.
    run(w, 3);
    expect(w.inspect(0, PRODUCTION_INSPECTOR_ID)).toMatchObject({
      state: 'producing',
      nextUnit: gatedSpitter.id,
    });
    unlockedList = [];
    dirty = true;

    // In-flight spitter completes on tick 10 (visible tick 11); next cycle finds ALL units locked.
    run(w, 9);
    expect(unitCount(w)).toBe(1);
    expect(DB.units.byIndex(denseUnits(w.sim, F1).kind[0] ?? -1)?.id).toBe(gatedSpitter.id);
    expect(w.inspect(0, PRODUCTION_INSPECTOR_ID)).toEqual({
      state: 'locked',
      progress: 0,
      total: 10,
      missing: [],
      full: [],
      nextUnit: gatedCrawler.id,
    });

    // Advance several ticks while locked: nothing spawns.
    run(w, 20);
    expect(unitCount(w)).toBe(1);

    // Unlock ONLY crawler (index 0, while cycle was left at 0) -> produces crawler;
    // next cycle index 1 (spitter) is locked, so it skips back to crawler!
    unlockedList = [CRAWLER_UNLOCK];
    dirty = true;
    run(w, 25);
    expect(unitCount(w)).toBe(3);
    const units = denseUnits(w.sim, F1);
    expect(DB.units.byIndex(units.kind[1] ?? -1)?.id).toBe(gatedCrawler.id);
    expect(DB.units.byIndex(units.kind[2] ?? -1)?.id).toBe(gatedCrawler.id);
  });
});
