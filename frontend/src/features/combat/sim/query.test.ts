// combat.nearestHostile / inWeaponReach / weaponRange: phase-fresh lazy
// bucket rebuilds mean pre-movement queries at tick 0 (and immediately
// after restoreSimulation) see current InWorld targetables without
// cross-tick staleness. Ties are deterministic by entity id.
import { describe, expect, it } from 'vitest';
import { evaluateStat, toFactionId } from '../../../core/index';
import type { EntityId } from '../../../core/index';
import { Faction, InWorld, restoreSimulation } from '../../../kernel/index';
import type { SimModule, SystemContext } from '../../../kernel/index';
import { Position } from '../../movement/sim/index';
import { WeaponRange } from '../protocol';
import { Weapon } from './components';
import { F1, makeWorld, ROBOT, buildWorld, robotInit, run } from './test-world';
import type { BuiltWorld } from './test-world';
import { createCombatModule } from './module';
import type { CombatModule } from './module';

const F2 = toFactionId(2);
const ROWS = ['.' + '.'.repeat(19)];

// Orders-phase probe recording the query results each tick.
function probe(world: () => BuiltWorld, out: (EntityId | null | number)[]): SimModule {
  return {
    id: 'frontline_td:test.q',
    install(builder) {
      builder.system({
        id: 'frontline_td:test.q',
        phase: 'orders',
        run(ctx: SystemContext) {
          const w = world();
          const combat: CombatModule = w.combat;
          const first = w.alive(0);
          const second = w.alive(1);
          out.push(combat.nearestHostile(ctx, F1, 8, 0, 30));
          // Filter excludes the nearer unit.
          out.push(combat.nearestHostile(ctx, F1, 8, 0, 30, (id) => id !== first));
          // Out-of-radius and same-faction cases.
          out.push(combat.nearestHostile(ctx, F1, 8, 0, 0.1));
          out.push(combat.nearestHostile(ctx, F2, 8, 0, 30));
          if (second >= 0) {
            out.push(combat.weaponRange(ctx, second as EntityId));
          }
        },
      });
    },
  };
}

describe('combat.nearestHostile', () => {
  it('returns the nearest hostile at tick 0 and later ticks, ties by lowest entity id', () => {
    const out: (EntityId | null | number)[] = [];
    // The probe closes over w (assigned by makeWorld); w.combat exists
    // before the first run() tick.
    const w = makeWorld({
      rows: ROWS,
      entities: [
        { parts: robotInit(ROBOT, 7, 0), faction: 2 },
        { parts: robotInit(ROBOT, 9, 0), faction: 2 },
      ],
      factions: [1, 2],
      extraModules: [probe(() => w, out)],
    });
    run(w, 2);
    // Tick 0 orders lazily builds the bucket grid and sees current InWorld
    // targetables immediately; tick 1 matches.
    expect(out[0]).toBe(w.alive(0));
    expect(out[1]).toBe(w.alive(1));
    expect(out[2]).toBeNull();
    expect(out[3]).toBeNull();
    expect(out[4]).toBeGreaterThan(0); // weaponRange
    // Equidistant hostiles → lowest id (first spawned).
    expect(out[5]).toBe(w.alive(0));
    expect(out[6]).toBe(w.alive(1));
    expect(out[7]).toBeNull();
    expect(out[8]).toBeNull();
    expect(out[9]).toBeGreaterThan(0); // weaponRange
  });

  it('orders queries return identical results on the first tick after restoreSimulation', () => {
    interface OrdersSample {
      tick: number;
      nearest: EntityId | null;
      inReachNear: boolean;
      inReachFar: boolean;
    }
    const samplesA: OrdersSample[] = [];
    const samplesB: OrdersSample[] = [];
    const makeOpts = (worldRef: () => BuiltWorld, sink: OrdersSample[]) => ({
      rows: ['.' + '.'.repeat(29)],
      entities: [
        { parts: robotInit(ROBOT, 5, 0), faction: 1 },
        { parts: robotInit(ROBOT, 25, 0), faction: 1 },
        { parts: robotInit(ROBOT, 7, 0), faction: 2 },
      ],
      factions: [1, 2],
      extraModules: [
        {
          id: 'frontline_td:test.restore_q',
          install(builder) {
            builder.system({
              id: 'frontline_td:test.restore_q',
              phase: 'orders' as const,
              run(ctx: SystemContext) {
                const w = worldRef();
                const fac = ctx.read(Faction);
                const pos = ctx.read(Position);
                const f1Units = [...ctx.query([Weapon, Position, Faction, InWorld])]
                  .filter((id) => fac.id[id] === F1)
                  .sort((x, y) => (pos.x[x] ?? 0) - (pos.x[y] ?? 0));
                const nearId = f1Units[0] as EntityId;
                const farId = f1Units[1] as EntityId;
                sink.push({
                  tick: ctx.tick,
                  nearest: w.combat.nearestHostile(ctx, F1, 5.5, 0.5, 30),
                  inReachNear: w.combat.inWeaponReach(ctx, nearId),
                  inReachFar: w.combat.inWeaponReach(ctx, farId),
                });
              },
            });
          },
        } satisfies SimModule,
      ],
    });

    const a = makeWorld(makeOpts(() => a, samplesA));
    run(a, 3);
    const saved = a.sim.serialize();

    const b = buildWorld(makeOpts(() => b, samplesB));
    b.attach(restoreSimulation(b.config, b.modules, saved));

    run(a, 1);
    run(b, 1);

    const postA = samplesA[samplesA.length - 1];
    const postB = samplesB[0];
    expect(postA).toBeDefined();
    expect(postB).toEqual(postA);
    expect(postB?.nearest).not.toBeNull();
    expect(postB?.inReachNear).toBe(true);
    expect(postB?.inReachFar).toBe(false);
    expect(b.sim.hash()).toBe(a.sim.hash());
  });

  it('caps WeaponRange at 256 and safely handles empty worlds and large query radii', () => {
    expect(evaluateStat(WeaponRange, 100, 500, 0, [])).toBe(256);

    let emptyResult: EntityId | null = 999 as EntityId;
    let hugeRadiusResult: EntityId | null = null;
    const emptyW = makeWorld({
      rows: ROWS,
      entities: [],
      factions: [1, 2],
      extraModules: [
        {
          id: 'frontline_td:test.empty_q',
          install(builder) {
            builder.system({
              id: 'frontline_td:test.empty_q',
              phase: 'orders',
              run(ctx) {
                emptyResult = emptyW.combat.nearestHostile(ctx, F1, 0, 0, 500);
              },
            });
          },
        },
      ],
    });
    run(emptyW, 1);
    expect(emptyResult).toBeNull();

    const populatedW = makeWorld({
      rows: ROWS,
      entities: [{ parts: robotInit(ROBOT, 15, 0), faction: 2 }],
      factions: [1, 2],
      extraModules: [
        {
          id: 'frontline_td:test.huge_q',
          install(builder) {
            builder.system({
              id: 'frontline_td:test.huge_q',
              phase: 'orders',
              run(ctx) {
                hugeRadiusResult = populatedW.combat.nearestHostile(ctx, F1, 0, 0, 1000);
              },
            });
          },
        },
      ],
    });
    run(populatedW, 1);
    expect(hugeRadiusResult).toBe(populatedW.alive(0));
  });

  it('isolates bucket state per SystemContext when one CombatModule is shared across restoreSimulation at tick K', () => {
    const sharedCombat = createCombatModule();
    let queriedInB: EntityId | null = null;

    const makeWorldWithSharedCombat = (
      hostileX: number,
      onOrders?: (ctx: SystemContext) => void,
    ) => {
      const w = buildWorld({
        rows: ['.' + '.'.repeat(39)],
        entities: [
          { parts: robotInit(ROBOT, 2, 0), faction: 1 },
          { parts: robotInit(ROBOT, hostileX, 0), faction: 2 },
        ],
        factions: [1, 2],
        extraModules: onOrders
          ? [
              {
                id: 'frontline_td:test.shared_probe',
                install(builder) {
                  builder.system({
                    id: 'frontline_td:test.shared_probe',
                    phase: 'orders',
                    run(ctx) {
                      onOrders(ctx);
                    },
                  });
                },
              },
            ]
          : [],
      });
      // Replace the per-world combat module with the shared CombatModule instance.
      const idx = w.modules.findIndex((m) => m === w.combat);
      w.modules[idx] = sharedCombat;
      return w;
    };

    // World B has a hostile at x=25; save it at tick 3 (where builtTick in A will also be 3).
    const srcB = makeWorldWithSharedCombat(25);
    srcB.open();
    run(srcB, 3);
    const savedB = srcB.sim.serialize();

    // World A (sharing the exact same `sharedCombat`) steps through tick 3 -> builtTick = 3 with hostile at x=8!
    const worldA = makeWorldWithSharedCombat(8);
    worldA.open();
    run(worldA, 4); // finishes tick 3, so sharedCombat last rebuilt at tick 3 for worldA

    // Now restore world B at tick 3 using the SAME `sharedCombat` and run 1 step (which runs tick 3? Wait:
    // serialize after 3 steps is at tick 3; next step runs tick 3! Let's verify: tick starts at 0,
    // 3 steps run ticks 0, 1, 2 -> sim.tick === 3; step() runs tick 3!).
    const worldB = makeWorldWithSharedCombat(25, (ctx) => {
      // Query near x=25 with radius 3: worldA had NO hostile near 25, worldB DOES!
      queriedInB = sharedCombat.nearestHostile(ctx, F1, 25.5, 0.5, 3);
    });
    worldB.attach(restoreSimulation(worldB.config, worldB.modules, savedB));
    run(worldB, 1);

    expect(queriedInB).not.toBeNull();
  });
});
