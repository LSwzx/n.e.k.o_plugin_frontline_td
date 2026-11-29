// Batch C production tests: recipes run via logistics intents, stall on
// missing inputs and on full outputs; miner placement requires its
// deposit surface; recipes resolve by structure kind index.
import { describe, expect, it } from 'vitest';
import { restoreSimulation } from '../../../kernel/index';
import { CargoStore } from '../../logistics/sim/index';
import { LogisticsNetworkChannel, type LogisticsNetwork } from '../../logistics/protocol';
import { PlaceCommand } from '../../construction/protocol';
import { PRODUCTION_INSPECTOR_ID, ProductionSpeed } from '../protocol';
import {
  CYCLE,
  ENERGY,
  F1,
  FACTORY,
  MAIN_BASE,
  MATERIAL,
  MINER,
  ORE,
  POWER_PLANT,
  buildWorld,
  makeWorld,
  run,
  structureInit,
} from './test-world';

const W = 40;
const H = 20;
const FLAT = Array.from({ length: H }, () => '.'.repeat(W));

// Miner store slots: 0 = energy (production), 1 = ore export.
const stocked =
  (energy: number, ore: number) =>
  (comp: unknown, init: Record<string, number>): Record<string, number> =>
    comp === CargoStore ? { ...init, amt0: energy, amt1: ore } : init;

describe('production recipes', () => {
  it('miner converts energy into ore once per recipe time', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
    });
    // Recipe: 200 milli energy -> 1000 milli ore every 40 ticks.
    run(w, 41);
    expect(w.storeAmount(0, ORE)).toBe(1000);
    expect(w.storeAmount(0, ENERGY)).toBe(10000 - 200);
    run(w, 40);
    expect(w.storeAmount(0, ORE)).toBe(2000);
  });

  it('stalls with waiting_inputs when an input is missing', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(0, 0)) }],
    });
    run(w, CYCLE);
    const section = w.inspect(0, 'frontline_td:production') as {
      state: string;
      missing: number[];
    };
    expect(section.state).toBe('waiting_inputs');
    expect(section.missing).toEqual([ENERGY]);
    expect(w.storeAmount(0, ORE)).toBe(0);
  });

  it('stalls with output_full when the export slot has no room', () => {
    // ore cap is 20000 milli; fill it exactly.
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 20000)) }],
    });
    run(w, CYCLE);
    const section = w.inspect(0, 'frontline_td:production') as { state: string };
    expect(section.state).toBe('output_full');
    // No input was consumed while stalled.
    expect(w.storeAmount(0, ENERGY)).toBe(10000);
  });

  it('multi-input recipe consumes all inputs', () => {
    // ammo_factory: 1 material + 1 energy -> 2 ammo every 2 s.
    const stockedFactory = (comp: unknown, init: Record<string, number>) =>
      comp === CargoStore ? { ...init, amt0: 10000, amt1: 10000, amt2: 0 } : init;
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(FACTORY, 10, 10, stockedFactory) }],
    });
    // 40-tick recipe: deposit at tick 40, then the next batch's inputs
    // are consumed immediately, so two input sets are gone by tick 45.
    run(w, 45);
    const material = w.storeAmount(0, MATERIAL);
    const energy = w.storeAmount(0, ENERGY);
    expect(material).toBe(10000 - 2000);
    expect(energy).toBe(10000 - 2000);
  });
});

describe('miner deposit rule', () => {
  it('rejects placement off the ore deposit', () => {
    const w = makeWorld({ rows: FLAT, factions: [1] });
    w.issue(PlaceCommand.type, { kind: 'frontline_td:miner', x: 10, y: 10, blueprint: false });
    run(w, 2);
    expect(w.rejections(F1)).toContain('needs_deposit');
  });
});

describe('main_base ore refining', () => {
  it('draws warehouse ore via self-attach, refines material, and exports it to stock', () => {
    const w = makeWorld({
      rows: FLAT,
      starts: [{ faction: F1, units: [], structures: [], stock: new Map([[ORE, 15]]) }],
      entities: [{ parts: structureInit(MAIN_BASE, 10, 10) }],
    });
    run(w, CYCLE * 6);
    const net = w.sim.snapshot(F1).channels[LogisticsNetworkChannel.id] as LogisticsNetwork;
    expect(net.stock[MATERIAL] ?? 0).toBeGreaterThan(0);
    expect((net.stock[ORE] ?? 0) + w.storeAmount(0, ORE)).toBeLessThan(15_000);
  });

  it('gives power_plant (production) priority over main_base (reserve) when ore is scarce', () => {
    const w = makeWorld({
      rows: FLAT,
      starts: [{ faction: F1, units: [], structures: [], stock: new Map([[ORE, 5]]) }],
      entities: [
        { parts: structureInit(MAIN_BASE, 10, 10) },
        { parts: structureInit(POWER_PLANT, 16, 10) },
      ],
    });
    run(w, 1);
    expect(w.storeAmount(1, ORE)).toBe(5_000);
    expect(w.storeAmount(0, ORE)).toBe(0);
  });
});

describe('ProductionSpeed stat and save/restore parity', () => {
  it('scales cycle completion speed and reports tick-unit progress in inspector', () => {
    // +100% ProductionSpeed (rate_bp: 10000) halves 40-tick miner recipe to 20 ticks.
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
      modifiers: [
        { stat: ProductionSpeed.id, op: 'rate_bp', value: 10000, source: 'test:overclock' },
      ],
    });
    run(w, 10);
    const mid = w.inspect(0, PRODUCTION_INSPECTOR_ID) as {
      state: string;
      progress: number;
      total: number;
    };
    expect(mid.state).toBe('producing');
    expect(mid.progress).toBe(20);
    expect(mid.total).toBe(40);
    // Completes on tick 20; DepositIntent resolves on tick 21.
    run(w, 10);
    expect(w.storeAmount(0, ORE)).toBe(0);
    run(w, 1);
    expect(w.storeAmount(0, ORE)).toBe(1000);
  });

  it('stalls without consuming inputs when ProductionSpeed is 0', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
      modifiers: [{ stat: ProductionSpeed.id, op: 'rate_bp', value: -10000, source: 'test:halt' }],
    });
    run(w, 45);
    expect(w.storeAmount(0, ENERGY)).toBe(10000);
    expect(w.storeAmount(0, ORE)).toBe(0);
    const section = w.inspect(0, PRODUCTION_INSPECTOR_ID) as { state: string; progress: number };
    expect(section.state).toBe('ready');
    expect(section.progress).toBe(0);
  });

  it('preserves fractional milli-work progress across save/restore', () => {
    // -50% ProductionSpeed (500 milli-work/tick): 40,000 / 500 = 80 ticks.
    // Save after the first logistics cycle (tick 22) and restore into a fresh world.
    const mods = [
      { stat: ProductionSpeed.id, op: 'rate_bp' as const, value: -5000, source: 'test:parity' },
    ];
    const wA = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
      modifiers: mods,
    });
    const wB = buildWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
      modifiers: mods,
    });
    run(wA, 22);
    const saved = wA.sim.serialize();
    const restored = restoreSimulation(wB.config, wB.modules, saved);
    wB.attach(restored);
    // Note: spawner.onStart populated wA.handles[0]; mirror handle 0 for storeAmount readout.
    wB.handles.push(...wA.handles);
    run(wA, 59);
    run(wB, 59);
    expect(wB.sim.hash()).toBe(wA.sim.hash());
    expect(wB.storeAmount(0, ORE)).toBe(1000);
    expect(wA.storeAmount(0, ORE)).toBe(1000);
  });
});
