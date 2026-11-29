// Stat/modifier pipeline (ADR 0013 / 0067): 3-stage add -> curve(rate_bp) -> mult_bp,
// clamping, rounding, ordering, despawn cleanup, save/restore, and single-writer enforcement.
import { describe, expect, it } from 'vitest';
import type { EntityHandle } from '../core/index';
import { toFactionId } from '../core/index';
import { createSimulation, restoreSimulation } from './simulation';
import type { SimModule, SpawnInit } from './types';
import { Faction, InWorld } from './contracts';
import { allStatDefs, defineModifier, defineStat, evaluateStat, getStatDef } from './index';
import { baseConfig, F1 } from './testing/helpers';

const SpeedStat = defineStat('frontline_td:test.stat.speed');
const GeomStat = defineStat('frontline_td:test.stat.geom');
const CurvedStat = defineStat('frontline_td:test.stat.curved', {
  curve: { kind: 'hyperbolic', mode: 'mul', capBp: 10000, halfAtBp: 10000 },
  quantize: 'floor',
});
const AddA = defineModifier('frontline_td:test.stat.add_a', SpeedStat, 'add');
const AddB = defineModifier('frontline_td:test.stat.add_b', SpeedStat, 'add');
const RateA = defineModifier('frontline_td:test.stat.rate_a', SpeedStat, 'rate_bp');
const RateB = defineModifier('frontline_td:test.stat.rate_b', SpeedStat, 'rate_bp');
const MultA = defineModifier('frontline_td:test.stat.mult_a', SpeedStat, 'mult_bp');
const MultB = defineModifier('frontline_td:test.stat.mult_b', SpeedStat, 'mult_bp');
const RateGeom = defineModifier('frontline_td:test.stat.rate_geom', GeomStat, 'rate_bp');
const AddCurved = defineModifier('frontline_td:test.stat.add_curved', CurvedStat, 'add');
const RateCurved = defineModifier('frontline_td:test.stat.rate_curved', CurvedStat, 'rate_bp');
const MultCurved = defineModifier('frontline_td:test.stat.mult_curved', CurvedStat, 'mult_bp');

// Spawns one entity per entry of `inits` (each is a spawn-init tail appended
// to Faction+InWorld) and exposes probes reading ctx.stat / modifiersOf.
function statModule(inits: readonly SpawnInit[], handles: (EntityHandle | null)[]): SimModule {
  return {
    id: 'frontline_td:test.stat',
    install(builder) {
      builder.onStart((ctx) => {
        inits.forEach((init, index) => {
          handles[index] = ctx.spawn([[Faction, { id: 1 }], [InWorld], ...init]);
        });
      });
      inits.forEach((_, index) => {
        builder.probe(`frontline_td:test.stat.q${index}`, (ctx) => {
          const id = ctx.resolve(handles[index] ?? (0 as EntityHandle));
          return id === null ? -1 : ctx.stat(SpeedStat, id, 100);
        });
        builder.probe(`frontline_td:test.stat.g${index}`, (ctx) => {
          const id = ctx.resolve(handles[index] ?? (0 as EntityHandle));
          return id === null ? -1 : ctx.stat(GeomStat, id, 2);
        });
        builder.probe(`frontline_td:test.stat.c${index}`, (ctx) => {
          const id = ctx.resolve(handles[index] ?? (0 as EntityHandle));
          return id === null ? -1 : ctx.stat(CurvedStat, id, 100);
        });
      });
    },
  };
}

function makeSim(modules: SimModule[]) {
  return createSimulation(
    baseConfig({ factions: [{ id: F1 }, { id: toFactionId(2) }], rngStreams: [] }),
    modules,
  );
}

describe('stats & modifiers', () => {
  it('stacks adds, rate_bp curve, and independent mult_bp multipliers in 3 stages', () => {
    const handles: (EntityHandle | null)[] = [];
    const sim = makeSim([
      statModule(
        [
          [
            [AddA, { value: 30 }],
            [AddB, { value: 20 }],
            [RateA, { value: 2500 }],
            [RateB, { value: -500 }],
          ],
          [
            [AddCurved, { value: 100 }],
            [RateCurved, { value: 10000 }],
            [MultCurved, { value: -5000 }],
          ],
        ],
        handles,
      ),
    ]);
    sim.step();
    // (100 + 50) * (10000 + 2000) / 10000 = 180
    expect(sim.probes()['frontline_td:test.stat.q0']).toBe(180);
    // Stage 1: 100 + 100 = 200.
    // Stage 2: hyperbolic(cap=10000, halfAt=10000, rate=10000) -> +5000bp -> 1.5x -> 300.
    // Stage 3: mult_bp=-5000 -> * 0.5 = 150.
    expect(sim.probes()['frontline_td:test.stat.c1']).toBe(150);
  });

  it('multiplies multiple mult_bp modifiers commutatively without diluting rate_bp', () => {
    const handles: (EntityHandle | null)[] = [];
    const sim = makeSim([
      statModule(
        [
          [
            [RateA, { value: 10000 }],
            [MultA, { value: -5000 }],
            [MultB, { value: 2000 }],
          ],
        ],
        handles,
      ),
    ]);
    sim.step();
    // 100 * 2.0 (rate_bp +100%) * 0.5 (mult_bp -50%) * 1.2 (mult_bp +20%) = 120
    expect(sim.probes()['frontline_td:test.stat.q0']).toBe(120);
  });

  it('returns the base value for an entity with no modifiers', () => {
    const handles: (EntityHandle | null)[] = [];
    const sim = makeSim([statModule([[]], handles)]);
    sim.step();
    expect(sim.probes()['frontline_td:test.stat.q0']).toBe(100);
  });

  it('clamps rate_bp linear multiplier at 0 and zeros on mult_bp <= -10000', () => {
    const handles: (EntityHandle | null)[] = [];
    const sim = makeSim([
      statModule([[[RateA, { value: -20000 }]], [[MultA, { value: -10000 }]]], handles),
    ]);
    sim.step();
    expect(sim.probes()['frontline_td:test.stat.q0']).toBe(0);
    expect(sim.probes()['frontline_td:test.stat.q1']).toBe(0);
  });

  it('keeps stat values fractional when quantize is none', () => {
    const handles: (EntityHandle | null)[] = [];
    const sim = makeSim([
      statModule(
        [
          [
            [RateGeom, { value: 3333 }],
            [RateA, { value: 5000 }],
          ],
        ],
        handles,
      ),
    ]);
    sim.step();
    // 100 * 1.5 = 150 (exact); 2 * 1.3333 = 2.6666 (fractional, not floored)
    expect(sim.probes()['frontline_td:test.stat.q0']).toBe(150);
    expect(sim.probes()['frontline_td:test.stat.g0']).toBeCloseTo(2.6666, 4);
  });

  it('negative adds lower the stat', () => {
    const handles: (EntityHandle | null)[] = [];
    const sim = makeSim([statModule([[[AddA, { value: -150 }]]], handles)]);
    sim.step();
    expect(sim.probes()['frontline_td:test.stat.q0']).toBe(-50);
  });

  it('modifiersOf lists active entity sources sorted by (stat id, source id)', () => {
    const handles: (EntityHandle | null)[] = [];
    const sim = makeSim([
      statModule(
        [
          [
            [RateGeom, { value: 100 }],
            [AddB, { value: 7 }],
            [AddA, { value: 5 }],
          ],
        ],
        handles,
      ),
    ]);
    sim.step();
    const inspection = sim.inspect(F1, handles[0] ?? (0 as EntityHandle));
    expect(inspection?.modifiers).toEqual([
      { stat: GeomStat.id, source: RateGeom.id, op: 'rate_bp', value: 100, scope: 'entity' },
      { stat: SpeedStat.id, source: AddA.id, op: 'add', value: 5, scope: 'entity' },
      { stat: SpeedStat.id, source: AddB.id, op: 'add', value: 7, scope: 'entity' },
    ]);
  });

  it('despawn removes modifiers: a recycled id starts clean', () => {
    const handles: (EntityHandle | null)[] = [];
    let spawned: EntityHandle | null = null;
    const churn: SimModule = {
      id: 'frontline_td:test.stat.churn',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.stat.churn.sys',
          phase: 'resolve',
          run(ctx) {
            if (ctx.tick === 1) {
              ctx.despawn(handles[0] ?? (0 as EntityHandle));
            }
            if (ctx.tick === 2) {
              spawned = ctx.spawn([[Faction, { id: 1 }], [InWorld]]);
            }
          },
        });
        builder.probe('frontline_td:test.stat.spawned', (ctx) => {
          const id = ctx.resolve(spawned ?? (0 as EntityHandle));
          return id === null ? -1 : ctx.stat(SpeedStat, id, 100);
        });
      },
    };
    const sim = makeSim([statModule([[[RateA, { value: 5000 }]]], handles), churn]);
    sim.step();
    sim.step();
    sim.step();
    expect(sim.probes()['frontline_td:test.stat.spawned']).toBe(100);
  });

  it('save/restore round-trips modifier state', () => {
    const handles: (EntityHandle | null)[] = [];
    const mods = () => [
      statModule(
        [
          [
            [AddA, { value: 40 }],
            [RateA, { value: 1000 }],
            [MultA, { value: 2500 }],
          ],
        ],
        handles,
      ),
    ];
    const sim = makeSim(mods());
    sim.step();
    sim.step();
    const saved = sim.serialize();
    sim.step();
    const restored = restoreSimulation(
      baseConfig({ factions: [{ id: F1 }, { id: toFactionId(2) }], rngStreams: [] }),
      mods(),
      saved,
    );
    restored.step();
    expect(restored.probes()['frontline_td:test.stat.q0']).toBe(
      sim.probes()['frontline_td:test.stat.q0'],
    );
    expect(restored.inspect(F1, handles[0] ?? (0 as EntityHandle))?.modifiers).toEqual(
      sim.inspect(F1, handles[0] ?? (0 as EntityHandle))?.modifiers,
    );
  });

  it('enforces a single writer per modifier component and exposes core stat helpers', () => {
    const claimer = (moduleId: string): SimModule => ({
      id: moduleId,
      install(builder) {
        builder.claimWriter(RateA);
      },
    });
    expect(() =>
      makeSim([claimer('frontline_td:test.stat.w1'), claimer('frontline_td:test.stat.w2')]),
    ).toThrow(/already has writer/);

    expect(getStatDef(SpeedStat.id)).toBe(SpeedStat);
    expect(allStatDefs()).toContain(CurvedStat);
    expect(evaluateStat(SpeedStat, 100, 20, 5000, [-5000])).toBe(90);
  });
});
