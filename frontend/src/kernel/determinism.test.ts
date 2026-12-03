import { describe, expect, it } from 'vitest';
import { handleId, hashCanonical } from '../core/index';
import type { CommandEnvelope, EntityHandle, Serializable } from '../core/index';
import { createBuilder, finalizeBuilder } from './builder';
import { createContext } from './context';
import { createInternals, CONTROLLER_STREAM_ID } from './internals';
import { defineGridLayer } from './layers';
import { restoreState, serializeState } from './serialize';
import { createSimulation, restoreSimulation } from './simulation';
import { runScenario } from './scenario';
import type { SimConfig, SimModule } from './types';
import { baseConfig, F1, F2 } from './testing/helpers';
import {
  createExerciseController,
  createExerciseModule,
  exerciseCommand,
  DespawnCommand,
  EXERCISE_RNG,
  SpawnCommand,
  type ExerciseSink,
} from './testing/exercise';

function scenarioConfig(): SimConfig {
  return baseConfig({
    grid: { width: 8, height: 8 },
    rngStreams: [
      { id: EXERCISE_RNG, purpose: 'exercise module randomness' },
      { id: CONTROLLER_STREAM_ID, purpose: 'controller decisions' },
    ],
    controllers: [createExerciseController(F1, 7)],
  });
}

function scenarioCommands(): CommandEnvelope[] {
  return [
    exerciseCommand(3, F2, SpawnCommand, { count: 3 }),
    exerciseCommand(9, F1, SpawnCommand, { count: 4 }),
    // Deliberately stale handle: the handler rejects it via ctx.reject,
    // exercising the deterministic rejection path too.
    exerciseCommand(12, F2, DespawnCommand, { handle: 1 }),
    // A command still pending at the save tick K=30 below, so the
    // save/restore test covers the pending-command queue.
    exerciseCommand(35, F2, SpawnCommand, { count: 2 }),
  ];
}

const TICKS = 60;

describe('determinism (architecture §10)', () => {
  it('golden state hash after N ticks', () => {
    const sink: ExerciseSink = { spawnedIds: [], despawnedIds: [] };
    const result = runScenario({
      config: scenarioConfig(),
      modules: [createExerciseModule(sink)],
      commands: scenarioCommands(),
      ticks: TICKS,
    });
    // Golden hash: update this literal only for intentional state changes.
    // Changed for ADR 0067: serializeState now persists tagSets, modifierEpoch,
    // unlockEpoch, modifierDomains, and unlockDomains.
    expect(result.hash).toBe('17c6405f37e2fe7d');
  });

  it('same scenario twice produces identical hash and command log', () => {
    const run = () =>
      runScenario({
        config: scenarioConfig(),
        modules: [createExerciseModule()],
        commands: scenarioCommands(),
        ticks: TICKS,
      });
    const a = run();
    const b = run();
    expect(a.hash).toBe(b.hash);
    expect(a.commandLog).toEqual(b.commandLog);
  });

  it('save at tick K, restore, continue to N: identical hash and a recycled id', () => {
    const K = 30;
    const sinkA: ExerciseSink = { spawnedIds: [], despawnedIds: [] };
    const moduleA = createExerciseModule(sinkA);
    const simA = createSimulation(scenarioConfig(), [moduleA]);
    // All scripted commands go in up front; the pending queue (serialized in
    // the save) carries the ones due after the save tick.
    for (const env of scenarioCommands()) {
      simA.submit(env);
    }
    let save: ReturnType<typeof simA.serialize> | null = null;
    for (let t = 0; t < TICKS; t++) {
      if (t === K) {
        save = simA.serialize();
      }
      simA.step();
    }
    expect(save).not.toBeNull();
    const saved = save as unknown as {
      scheduled: { queue: unknown[] };
      tickEvents: unknown[];
      commands: { pending: unknown[] };
    };
    // The save must be non-trivial: scheduled effects pending, at least one
    // not-yet-due command, and events from the last completed tick.
    expect(saved.scheduled.queue.length).toBeGreaterThan(0);
    expect(saved.commands.pending.length).toBeGreaterThan(0);
    expect(saved.tickEvents.length).toBeGreaterThan(0);

    const sinkB: ExerciseSink = { spawnedIds: [], despawnedIds: [] };
    const moduleB = createExerciseModule(sinkB);
    const simB = restoreSimulation(scenarioConfig(), [moduleB], save ?? {});
    for (let t = K; t < TICKS; t++) {
      simB.step();
    }
    expect(simB.tick).toBe(simA.tick);
    expect(simB.hash()).toBe(simA.hash());

    // At least one bitecs id must have been recycled during the run, so the
    // save/restore path actually exercised index reconstruction.
    const rawIds = sinkA.spawnedIds.map((h) => handleId(h as EntityHandle));
    expect(new Set(rawIds).size).toBeLessThan(rawIds.length);
  });

  it('save at tick 0, restore, and step reproduces uninterrupted run including onStart changedLayers', () => {
    const InitLayer = defineGridLayer('frontline_td:test.init_layer', 'u8', {
      perFaction: false,
    });
    const StepLayer = defineGridLayer('frontline_td:test.step_layer', 'u8', {
      perFaction: false,
    });
    const makeLayerInitMod = (): SimModule => ({
      id: 'frontline_td:test.init_layer_mod',
      install(builder) {
        const initW = builder.claimLayerWriter(InitLayer);
        const stepW = builder.claimLayerWriter(StepLayer);
        builder.onStart((ctx) => {
          ctx.writeLayer(initW)[0] = 3;
        });
        builder.system({
          id: 'frontline_td:test.init_layer_sys',
          phase: 'capture_fog',
          run(ctx) {
            if (ctx.tick === 0) {
              ctx.writeLayer(stepW)[0] = 9;
            }
          },
        });
      },
    });

    const cfg = { ...scenarioConfig(), grid: { width: 4, height: 4 } };
    const simA = createSimulation(cfg, [createExerciseModule(), makeLayerInitMod()]);
    expect(simA.changedLayers()).toEqual(['frontline_td:test.init_layer']);
    const save0 = simA.serialize();
    const simB = restoreSimulation(cfg, [createExerciseModule(), makeLayerInitMod()], save0);

    expect(simB.tick).toBe(0);
    expect(simB.snapshot(F1).tick).toBe(0);
    expect(simB.changedLayers()).toEqual(['frontline_td:test.init_layer']);
    expect(simB.hash()).toBe(simA.hash());

    simA.step();
    simB.step();
    expect(simB.tick).toBe(1);
    expect(simA.changedLayers()).toEqual([
      'frontline_td:test.heat',
      'frontline_td:test.step_layer',
    ]);
    expect(simB.changedLayers()).toEqual(simA.changedLayers());
    expect(simB.hash()).toBe(simA.hash());
  });

  it('1-tick post-restore hash() matches when module state load() writes a grid layer', () => {
    const MirrorLayer = defineGridLayer('frontline_td:test.mirror_layer', 'u8', {
      perFaction: false,
    });
    const makeLayerModule = (): SimModule => {
      let mirrored = 0;
      return {
        id: 'frontline_td:test.mirror_mod',
        install(builder) {
          const writer = builder.claimLayerWriter(MirrorLayer);
          builder.system({
            id: 'frontline_td:test.mirror_sys',
            phase: 'capture_fog',
            run(ctx) {
              if (ctx.tick === 0) {
                mirrored = 7;
                ctx.writeLayer(writer)[0] = mirrored;
              }
            },
          });
          builder.state('frontline_td:test.mirror_mod', {
            save: () => ({ mirrored }),
            load: (data) => {
              mirrored = (data as { mirrored: number }).mirrored;
            },
          });
        },
      };
    };

    const cfg = baseConfig({ grid: { width: 4, height: 4 }, controllers: [] });
    const simA = createSimulation(cfg, [makeLayerModule()]);
    simA.step();
    const saved = simA.serialize();

    const simB = restoreSimulation(cfg, [makeLayerModule()], saved);
    simA.step();
    simB.step();
    expect(simB.hash()).toBe(simA.hash());
    expect(simB.changedLayers()).toEqual([]);

    // Directly exercise restoreState when load() calls ctx.writeLayer():
    // changedLayers must remain empty so the next tick's snapshot/hash
    // matches the uninterrupted run.
    const internals = createInternals(cfg);
    const ctx = createContext(internals);
    const builder = createBuilder(internals, 'frontline_td:test.mirror_mod');
    const writer = builder.claimLayerWriter(MirrorLayer);
    let mirroredVal = 0;
    builder.state('frontline_td:test.mirror_mod', {
      save: () => ({ mirrored: mirroredVal }),
      load: (data) => {
        mirroredVal = (data as { mirrored: number }).mirrored;
        ctx.writeLayer(writer)[0] = mirroredVal;
      },
    });
    finalizeBuilder(internals);
    restoreState(internals, saved);

    expect(internals.changedLayers.size).toBe(0);
    expect([...internals.lastChangedLayers]).toEqual(['frontline_td:test.mirror_layer']);
    expect(hashCanonical(serializeState(internals))).toBe(hashCanonical(saved));
  });

  it('restoreState loads moduleStates in registration order regardless of JSON key order and rejects unknown keys', () => {
    const loadOrder: string[] = [];
    const modA: SimModule = {
      id: 'frontline_td:test.z_first',
      install(builder) {
        builder.state('frontline_td:test.z_first', {
          save: () => 1,
          load: () => {
            loadOrder.push('z_first');
          },
        });
      },
    };
    const modB: SimModule = {
      id: 'frontline_td:test.a_second',
      install(builder) {
        builder.state('frontline_td:test.a_second', {
          save: () => 2,
          load: () => {
            loadOrder.push('a_second');
          },
        });
      },
    };
    const cfg = baseConfig({ grid: { width: 4, height: 4 }, controllers: [] });
    const sim = createSimulation(cfg, [modA, modB]);
    const saved = sim.serialize() as Record<string, Serializable> & {
      moduleStates: Record<string, Serializable>;
    };
    const reversed: Record<string, Serializable> = {
      ...saved,
      moduleStates: {
        'frontline_td:test.a_second': saved.moduleStates['frontline_td:test.a_second'] ?? 2,
        'frontline_td:test.z_first': saved.moduleStates['frontline_td:test.z_first'] ?? 1,
      },
    };
    restoreSimulation(cfg, [modA, modB], reversed);
    expect(loadOrder).toEqual(['z_first', 'a_second']);

    const withUnknown: Record<string, Serializable> = {
      ...saved,
      moduleStates: {
        ...saved.moduleStates,
        'frontline_td:test.bogus': {},
      },
    };
    expect(() => restoreSimulation(cfg, [modA, modB], withUnknown)).toThrow(
      /unknown module state/i,
    );
  });
});
