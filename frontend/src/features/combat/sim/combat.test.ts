// Batch C combat tests: deterministic acquire+fire, cost gating and
// resupply, ordered damage with a single death event, cleanup-phase death
// readers (goal release, footprint free), symmetry and save/restore.
import { describe, expect, it } from 'vitest';
import { MILLI, snapshotFactionStat, toFactionId } from '../../../core/index';
import type { EntityHandle, EntityId } from '../../../core/index';
import {
  Faction,
  InWorld,
  SubjectTags,
  UnderConstruction,
  defineModifier,
  restoreSimulation,
} from '../../../kernel/index';
import type { SimModule } from '../../../kernel/index';
import { CargoStore, EnergyEmptyModifier, PowerOutModifier } from '../../logistics/sim/index';
import { CargoCapacity, SLOT_EXPORT, SLOT_SITE } from '../../logistics/protocol';
import { MoveCommand, MoveTarget } from '../../movement/sim/index';
import { StructuresChannel } from '../../construction/protocol';
import type { ConstructionStructures } from '../../construction/protocol';
import { FireRate, Health, healthFraction } from './index';
import {
  AttackDamage,
  CombatDied,
  CombatShot,
  DamageIntent,
  DamageTaken,
  MaxHealth,
  WeaponRange,
  WeaponShotCost,
} from '../protocol';
import {
  AMMO,
  BASE,
  CYCLE,
  ENERGY,
  F1,
  ROBOT,
  TURRET,
  buildWorld,
  makeWorld,
  robotInit,
  run,
  structureInit,
} from './test-world';
import { loadContent } from '../../../content/index';
import { must } from '../../../testing/index';
import { COMBAT_INSPECTOR_ID } from '../protocol';

const CRAWLER = must(loadContent().units.byId('frontline_td:crawler'), 'crawler');

const W = 40;
const H = 20;
const FLAT = Array.from({ length: H }, () => '.'.repeat(W));

// Turret store slots: 0 = energy, 1 = ammo (content order).
const ammo =
  (amount: number, energy = 20000) =>
  (comp: unknown, init: Record<string, number>): Record<string, number> =>
    comp === CargoStore ? { ...init, amt0: energy, amt1: amount } : init;

const SHOT = CombatShot.type;
const DIED = CombatDied.type;

// Test module emitting one massive DamageIntent at `tick` against the
// handle returned by `targetOf` (read lazily so test handles work).
function killerModule(tick: number, targetOf: () => number): SimModule {
  return {
    id: 'frontline_td:test.killer',
    install(builder) {
      builder.system({
        id: 'frontline_td:test.killer',
        phase: 'combat_intent',
        emits: [DamageIntent],
        run(ctx) {
          const target = targetOf();
          if (ctx.tick === tick && target !== 0) {
            ctx.emit(DamageIntent, { target, amount: 10 * MILLI * MILLI });
          }
        },
      });
    },
  };
}

describe('acquire and fire', () => {
  it('turret shoots a hostile robot in range, drains ammo and kills it', () => {
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(40000)) },
        { parts: robotInit(ROBOT, 14, 10), faction: 2 },
      ],
    });
    run(w, 120);
    // 9 shots x 6000 damage kills 50000 hp; cooldown 8 ticks. The robot
    // fires back, so filter shot events by the turret's handle.
    expect(w.alive(1)).toBe(-1);
    expect(w.events(DIED).length).toBe(1);
    const turretShots = w
      .events(SHOT)
      .filter((p) => (p as { from: number }).from === Number(w.handles[0]));
    expect(turretShots.length).toBe(9);
    expect(w.storeAmount(0, AMMO)).toBe(40000 - 9 * 1000);
  });

  it('does not fire at targets beyond range', () => {
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(40000)) },
        { parts: robotInit(ROBOT, 20, 10), faction: 2 },
      ],
    });
    run(w, 60);
    expect(w.events(SHOT).length).toBe(0);
    expect(w.hp(1)).toBe(50 * MILLI);
  });

  it('does not fire at own faction', () => {
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(40000)) },
        { parts: robotInit(ROBOT, 14, 10), faction: 1 },
      ],
    });
    run(w, 60);
    expect(w.events(SHOT).length).toBe(0);
    expect(w.hp(1)).toBe(50 * MILLI);
  });
});

describe('cost gating', () => {
  it('holds fire while ammo is empty and resumes after resupply', () => {
    // Without a network an empty turret can never fire.
    const dry = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(0)) },
        { parts: robotInit(ROBOT, 14, 10), faction: 2 },
      ],
    });
    run(dry, 60);
    expect(
      dry.events(SHOT).filter((p) => (p as { from: number }).from === Number(dry.handles[0]))
        .length,
    ).toBe(0);
    expect(dry.hp(1)).toBe(50 * MILLI);

    // With a stocked warehouse inside service range the lifeline ammo
    // slot is refilled by logistics and firing resumes.
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(BASE, 2, 2) },
        { parts: structureInit(TURRET, 8, 8, ammo(0)) },
        { parts: robotInit(ROBOT, 12, 8), faction: 2 },
      ],
      starts: [
        {
          faction: F1,
          units: [],
          stock: new Map([
            [AMMO, 50],
            [ENERGY, 50],
          ]),
        },
      ],
    });
    expect(w.storeAmount(1, AMMO)).toBe(0);
    run(w, CYCLE * 8);
    expect(
      w.events(SHOT).filter((p) => (p as { from: number }).from === Number(w.handles[1])).length,
    ).toBeGreaterThan(0);
    expect(w.storeAmount(1, AMMO)).toBeGreaterThan(0);
  });

  it('robot laser drains its battery and stops firing at zero', () => {
    // One shot costs 200 milli of energy; a 400-milli battery allows two.
    const smallBattery = (comp: unknown, init: Record<string, number>) =>
      comp === CargoStore ? { ...init, baseCap0: 400, cap0: 400, amt0: 400, rate0: 0 } : init;
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: robotInit(ROBOT, 10, 10, smallBattery) },
        { parts: robotInit(ROBOT, 12, 10, smallBattery), faction: 2 },
      ],
    });
    run(w, 100);
    // Each robot fires exactly twice, then goes silent.
    expect(w.events(SHOT).length).toBe(4);
    expect(w.hp(0)).toBe(50 * MILLI - 2 * 4000);
    expect(w.hp(1)).toBe(50 * MILLI - 2 * 4000);
    expect(w.storeAmount(0, ENERGY)).toBe(0);
  });
});

describe('damage resolution and death', () => {
  it('emits combat.died exactly once under focused fire', () => {
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 8, ammo(40000)) },
        { parts: structureInit(TURRET, 10, 12, ammo(40000)) },
        { parts: robotInit(ROBOT, 14, 10), faction: 2 },
      ],
    });
    run(w, 120);
    expect(w.alive(2)).toBe(-1);
    expect(w.events(DIED).length).toBe(1);
    const died = w.events(DIED)[0] as { handle: number; faction: number };
    expect(died.faction).toBe(2);
  });

  it('keeps the current target while valid, then switches to the next', () => {
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(40000)) },
        { parts: robotInit(ROBOT, 14, 10), faction: 2 },
        { parts: robotInit(ROBOT, 16, 10), faction: 2 },
      ],
    });
    run(w, 80);
    // The nearer robot is killed first.
    expect(w.alive(1)).toBe(-1);
    const died = w.events(DIED)[0] as { handle: number };
    expect(died.handle).toBe(Number(w.handles[1]));
    run(w, 120);
    expect(w.alive(2)).toBe(-1);
    expect(w.events(DIED).length).toBe(2);
  });
});

describe('death cleanup', () => {
  it('releases the shared pathing goal of dead movers', () => {
    let killed = 0;
    const goalProbe: SimModule = {
      id: 'frontline_td:test.goal',
      install(builder) {
        // Goal ids start at 0, so encode goal+1 (0 = nobody moving).
        builder.probe('frontline_td:test.goal', (ctx) => {
          const target = ctx.read(MoveTarget);
          for (const id of ctx.query([MoveTarget])) {
            if ((target.active[id] ?? 0) === 1) {
              return (target.goal[id] ?? 0) + 1;
            }
          }
          return 0;
        });
      },
    };
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [{ parts: robotInit(ROBOT, 5, 10) }, { parts: robotInit(ROBOT, 6, 10) }],
      extraModules: [goalProbe, killerModule(8, () => killed)],
    });
    // Entities spawn on the first step; handles exist only afterwards.
    run(w, 1);
    w.issue(MoveCommand.type, {
      units: [Number(w.handles[0]), Number(w.handles[1])],
      x: 30,
      y: 10,
    });
    run(w, 4);
    const encoded = w.sim.probes()['frontline_td:test.goal'] ?? 0;
    expect(encoded).toBeGreaterThan(0);
    const goal = encoded - 1;
    expect(w.pathing.goalRefCount(goal)).toBe(2);
    // Kill the first mover mid-flight; its goal share must be released.
    killed = Number(w.handles[0]);
    run(w, 6);
    expect(w.alive(0)).toBe(-1);
    expect(w.pathing.goalRefCount(goal)).toBe(1);
  });

  it('frees the footprint of a dead structure and reopens pathing', () => {
    let target = 0;
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      starts: [
        {
          faction: F1,
          units: [],
          structures: [{ kind: TURRET.index, x: 10, y: 10 }],
        },
      ],
      extraModules: [killerModule(6, () => target)],
    });
    run(w, 3);
    expect(w.terrain.blocked(10, 10)).toBe(true);
    expect(w.terrain.passable(10, 10, 0)).toBe(false);
    const channel = w.sim.snapshot(F1).channels[StructuresChannel.id] as ConstructionStructures;
    target = channel.handles[0] ?? 0;
    expect(target).toBeGreaterThan(0);
    run(w, 6);
    // Death ran through cleanup: operational turret despawned, footprint
    // unblocked for pathing, and a dormant rebuild blueprint marks the spot.
    const after = w.sim.snapshot(F1).channels[StructuresChannel.id] as ConstructionStructures;
    expect(after.handles.length).toBe(1);
    expect(after.state[0]).toBe(0); // STATE_BLUEPRINT
    expect(after.flags?.[0]).toBe(1); // STRUCT_FLAG_REBUILD
    expect(w.terrain.blocked(10, 10)).toBe(false);
    expect(w.terrain.passable(10, 10, 0)).toBe(true);
  });
});

describe('symmetry and determinism', () => {
  it('a mirrored duel stays symmetric', () => {
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 8, 10, ammo(40000)) },
        { parts: robotInit(ROBOT, 12, 10), faction: 2 },
        { parts: structureInit(TURRET, 32, 10, ammo(40000)), faction: 2 },
        { parts: robotInit(ROBOT, 28, 10), faction: 1 },
      ],
    });
    run(w, 40);
    expect(w.hp(1)).toBe(w.hp(3));
    expect(w.hp(0)).toBe(w.hp(2));
  });

  it('save/restore mid-fight keeps the hash and the run identical', () => {
    const OPTS = {
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(40000)) },
        { parts: robotInit(ROBOT, 13, 10), faction: 2 },
      ],
    };
    const a = makeWorld(OPTS);
    run(a, 30);
    const saved = a.sim.serialize();
    const b = buildWorld(OPTS);
    b.attach(restoreSimulation(b.config, b.modules, saved));
    run(a, 60);
    run(b, 60);
    expect(b.sim.hash()).toBe(a.sim.hash());
    expect(b.hp(1)).toBe(a.hp(1));
  });
});

describe('power blackout and FireRate modifier pipeline (ADR 0066)', () => {
  it('turret ceases fire at 0 energy despite full ammo, gets PowerOut only (no MoveSpeed), and resumes on refill', () => {
    // Spawn hostile after the initial tick-0 logistics cycle syncs PowerOutModifier
    // on the 0-energy turret; it must fire 0 shots despite holding 40u ammo.
    const spawnHostileTick1: SimModule = {
      id: 'frontline_td:test.spawn_hostile',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.spawn_hostile.sys',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 1) {
              ctx.spawn([[Faction, { id: 2 }], [InWorld], ...robotInit(ROBOT, 14, 10)]);
            }
          },
        });
      },
    };
    const dry = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [{ parts: structureInit(TURRET, 10, 10, ammo(40_000, 0)) }],
      extraModules: [spawnHostileTick1],
    });
    run(dry, CYCLE * 2);
    const turretShotsDry = dry
      .events(SHOT)
      .filter((p) => (p as { from: number }).from === Number(dry.handles[0]));
    expect(turretShotsDry).toHaveLength(0);
    const dryInspect = dry.sim.inspect(F1, dry.handles[0] ?? (0 as EntityHandle));
    const dryMods = dryInspect?.modifiers.map((m) => m.source) ?? [];
    expect(dryMods).toContain(PowerOutModifier.id);
    expect(dryMods).not.toContain(EnergyEmptyModifier.id);

    // When connected to stocked main_base, energy refills on next cycle, PowerOut
    // clears, and the turret opens fire.
    const live = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(BASE, 2, 2) },
        { parts: structureInit(TURRET, 8, 8, ammo(40_000, 0)) },
        { parts: robotInit(ROBOT, 12, 8), faction: 2 },
      ],
      starts: [{ faction: F1, units: [], stock: new Map([[ENERGY, 50]]) }],
    });
    run(live, CYCLE * 3);
    const turretShotsLive = live
      .events(SHOT)
      .filter((p) => (p as { from: number }).from === Number(live.handles[1]));
    expect(turretShotsLive.length).toBeGreaterThan(0);
    const liveMods =
      live.sim
        .inspect(F1, live.handles[1] ?? (0 as EntityHandle))
        ?.modifiers.map((m) => m.source) ?? [];
    expect(liveMods).not.toContain(PowerOutModifier.id);
  });

  it('scales weapon cooldown deterministically through FireRate modifiers', () => {
    const DoubleRate = defineModifier('frontline_td:test.double_fire_rate', FireRate, 'rate_bp');
    const boostModule: SimModule = {
      id: 'frontline_td:test.fire_rate_boost',
      install(builder) {
        const boostW = builder.claimWriter(DoubleRate);
        builder.system({
          id: 'frontline_td:test.apply_fire_rate',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 1) {
              for (const ent of ctx.query([Health])) {
                const eid = ent as EntityId;
                const h = ctx.handleOf(eid);
                if (h !== null && !ctx.has(DoubleRate, eid)) {
                  ctx.addComponent(boostW, h, { value: 10000 });
                }
              }
            }
          },
        });
      },
    };
    // Turret base cooldown is 8 ticks; +10000 bp (2x FireRate) halves cooldown to 4 ticks.
    const fast = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(40_000, 20_000)) },
        { parts: structureInit(BASE, 14, 10), faction: 2 },
      ],
      extraModules: [boostModule],
    });
    const baseTarget = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(40_000, 20_000)) },
        { parts: structureInit(BASE, 14, 10), faction: 2 },
      ],
    });
    run(baseTarget, 20);
    run(fast, 20);
    const shotsBase = baseTarget.events(SHOT).length;
    const shotsFast = fast.events(SHOT).length;
    expect(shotsFast).toBeGreaterThan(shotsBase);
  });

  it('keeps PowerOutModifier (-10000 mult_bp) at 0 shots even with +50000 rate_bp FireRate buff', () => {
    const MassiveRate = defineModifier(
      'frontline_td:test.massive_fire_rate_buff',
      FireRate,
      'rate_bp',
    );
    const mod: SimModule = {
      id: 'frontline_td:test.power_out_vs_buff',
      install(builder) {
        const buffW = builder.claimWriter(MassiveRate);
        builder.system({
          id: 'frontline_td:test.apply_massive_rate',
          phase: 'orders',
          run(ctx) {
            for (const ent of ctx.query([Health])) {
              const eid = ent as EntityId;
              const h = ctx.handleOf(eid);
              if (h !== null && !ctx.has(MassiveRate, eid)) {
                ctx.addComponent(buffW, h, { value: 50000 });
              }
            }
          },
        });
      },
    };
    const spawnHostileTick1: SimModule = {
      id: 'frontline_td:test.spawn_hostile_blackout',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.spawn_hostile_blackout.sys',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 1) {
              ctx.spawn([[Faction, { id: 2 }], [InWorld], ...robotInit(ROBOT, 14, 10)]);
            }
          },
        });
      },
    };
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [{ parts: structureInit(TURRET, 10, 10, ammo(40_000, 0)) }],
      extraModules: [mod, spawnHostileTick1],
    });
    run(w, CYCLE * 2);
    const turretShots = w
      .events(SHOT)
      .filter((p) => (p as { from: number }).from === Number(w.handles[0]));
    expect(turretShots).toHaveLength(0);
    const inspect = w.sim.inspect(F1, w.handles[0] ?? (0 as EntityHandle));
    const powerOut = inspect?.modifiers.find((m) => m.source === PowerOutModifier.id);
    expect(powerOut?.op).toBe('mult_bp');
    expect(powerOut?.value).toBe(-10000);
  });
});

describe('ADR 0067 combat stats and MaxHealth epoch sync', () => {
  it('syncs MaxHealth on epoch changes (scales hp proportionally on buff/debuff), guards baseMax=0, and matches on restore', () => {
    const F2 = toFactionId(2);
    const domainMod: SimModule = {
      id: 'frontline_td:test.max_health_domain',
      install(builder) {
        const domain = builder.claimModifierDomain('frontline_td:test.max_hp');
        builder.onStart((ctx) => {
          // Raw [Health, { hp, max }] without baseMax must not collapse max to 1.
          ctx.spawn([[Faction, { id: 2 }], [InWorld], [Health, { hp: 20_000, max: 20_000 }]]);
        });
        builder.system({
          id: 'frontline_td:test.max_hp_toggle',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 0) {
              ctx.setModifierDomain(domain, F1, [
                {
                  stat: MaxHealth.id,
                  op: 'rate_bp',
                  value: 5000,
                  source: 'frontline_td:test.hp_buff',
                },
              ]);
              ctx.setModifierDomain(domain, F2, [
                {
                  stat: MaxHealth.id,
                  op: 'rate_bp',
                  value: 5000,
                  source: 'frontline_td:test.hp_buff',
                },
              ]);
            } else if (ctx.tick === 3) {
              ctx.setModifierDomain(domain, F1, [
                {
                  stat: MaxHealth.id,
                  op: 'rate_bp',
                  value: -5000,
                  source: 'frontline_td:test.hp_debuff',
                },
              ]);
            } else if (ctx.tick === 5) {
              ctx.clearModifierDomain(domain, F2);
            }
          },
        });
        builder.probe('frontline_td:test.raw_max', (ctx) => {
          for (const id of ctx.query([Health])) {
            if (ctx.read(Faction).id[id] === 2) {
              return ctx.read(Health).max[id] ?? 0;
            }
          }
          return 0;
        });
      },
    };

    const opts = {
      rows: FLAT,
      factions: [1, 2],
      entities: [{ parts: robotInit(ROBOT, 5, 5) }],
      extraModules: [domainMod],
    };
    const w = makeWorld(opts);
    run(w, 2);
    // Robot baseMax = 50_000 -> +5000 rate_bp => 75_000 (delta +25_000 added to hp).
    expect(w.inspect(0, 'frontline_td:combat')).toMatchObject({ hp: 75_000, max: 75_000 });
    // Raw entity (baseMax omitted at spawn) scaled 20_000 -> 30_000.
    expect(w.sim.probes()['frontline_td:test.raw_max']).toBe(30_000);

    // Save/restore mid-run preserves hash and hp/max identically across debuff.
    const saved = w.sim.serialize();
    const restored = buildWorld(opts);
    restored.attach(restoreSimulation(restored.config, restored.modules, saved));

    run(w, 4);
    run(restored, 4);
    expect(restored.sim.hash()).toBe(w.sim.hash());
    // At tick 3, F1 switched to -5000 rate_bp => 25_000 max; hp clamps from 75_000 to 25_000.
    expect(w.inspect(0, 'frontline_td:combat')).toMatchObject({ hp: 25_000, max: 25_000 });
    const h0 = w.handles[0];
    expect(h0).toBeDefined();
    if (h0 !== undefined) {
      expect(restored.sim.inspect(F1, h0)?.sections['frontline_td:combat']).toMatchObject({
        hp: 25_000,
        max: 25_000,
      });
    }
    // At tick 5, F2 modifier cleared => raw entity restores to original 20_000 (not 30_000!).
    expect(w.sim.probes()['frontline_td:test.raw_max']).toBe(20_000);
  });

  it('scales AttackDamage linearly and DamageTaken hyperbolically', () => {
    const mod: SimModule = {
      id: 'frontline_td:test.damage_pipeline',
      install(builder) {
        const domain = builder.claimModifierDomain('frontline_td:test.dmg');
        builder.onStart((ctx) => {
          // F1 AttackDamage +5000 rate_bp => 1.5x (turret 6000 -> 9000).
          ctx.setModifierDomain(domain, F1, [
            {
              stat: AttackDamage.id,
              op: 'rate_bp',
              value: 5000,
              source: 'frontline_td:test.atk',
            },
          ]);
          // F2 DamageTaken +30000 rate_bp with hyperbolic capBp=20000, halfAtBp=10000:
          // gain = floor(20000*30000 / 40000) = 15000 => 2.5x damage taken (9000 * 2.5 = 22500).
          ctx.setModifierDomain(domain, toFactionId(2), [
            {
              stat: DamageTaken.id,
              op: 'rate_bp',
              value: 30000,
              source: 'frontline_td:test.vuln',
            },
          ]);
        });
      },
    };
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(40_000)) },
        { parts: structureInit(BASE, 14, 10), faction: 2 },
      ],
      extraModules: [mod],
    });
    run(w, 1);
    const baseMaxHp = (BASE.hp ?? 0) * MILLI;
    expect(baseMaxHp).toBeGreaterThan(0);
    expect(w.hp(1)).toBe(baseMaxHp - 22_500);

    // Negative rate_bp on DamageTaken is reciprocal-symmetric: -10000 => 0.5x damage taken.
    const armorMod: SimModule = {
      id: 'frontline_td:test.armor',
      install(builder) {
        const domain = builder.claimModifierDomain('frontline_td:test.armor_dom');
        builder.onStart((ctx) => {
          ctx.setModifierDomain(domain, toFactionId(2), [
            {
              stat: DamageTaken.id,
              op: 'rate_bp',
              value: -10000,
              source: 'frontline_td:test.armor',
            },
          ]);
        });
      },
    };
    const armored = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(40_000)) },
        { parts: structureInit(BASE, 14, 10), faction: 2 },
      ],
      extraModules: [armorMod],
    });
    run(armored, 1);
    // Turret base damage 6000 * 0.5 = 3000.
    expect(armored.hp(1)).toBe(baseMaxHp - 3_000);
  });

  it('scales WeaponShotCost hyperbolically before affordability check and ConsumeIntent', () => {
    const discountMod: SimModule = {
      id: 'frontline_td:test.shot_cost_discount',
      install(builder) {
        const domain = builder.claimModifierDomain('frontline_td:test.cost_dom');
        builder.onStart((ctx) => {
          // -10000 rate_bp => gain=10000 => reciprocal 5000 bp (0.5x): 1000 -> 500 ammo/shot.
          ctx.setModifierDomain(domain, F1, [
            {
              stat: WeaponShotCost.id,
              op: 'rate_bp',
              value: -10000,
              source: 'frontline_td:test.efficiency',
            },
          ]);
        });
      },
    };
    // With 1000 ammo, baseline allows 1 shot; 0.5x cost allows 2 shots.
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(1_000)) },
        { parts: structureInit(BASE, 14, 10), faction: 2 },
      ],
      extraModules: [discountMod],
    });
    run(w, 20);
    expect(w.events(SHOT)).toHaveLength(2);
    expect(w.storeAmount(0, AMMO)).toBe(0);
  });

  it('applies WeaponRange log curve consistently across weaponRange, inWeaponReach, combat.fire, and snapshotFactionStat', () => {
    let observedRange = 0;
    let observedInReach = false;
    const baseRange = TURRET.weapon?.range ?? 0;
    expect(baseRange).toBeGreaterThan(0);

    const rangeMod = (withBuff: boolean): SimModule => ({
      id: 'frontline_td:test.range_mod',
      install(builder) {
        const domain = builder.claimModifierDomain('frontline_td:test.range_dom');
        builder.onStart((ctx) => {
          if (withBuff) {
            ctx.setModifierDomain(domain, F1, [
              {
                stat: WeaponRange.id,
                op: 'rate_bp',
                value: 10000,
                source: 'frontline_td:test.optics',
                tags: ['frontline_td:role.turret'],
              },
            ]);
          }
          ctx.spawn([
            [Faction, { id: 1 }],
            [InWorld],
            [SubjectTags, { id: ctx.internTags(TURRET.tags) }],
            ...structureInit(TURRET, 10, 10, ammo(40_000)),
          ]);
          ctx.spawn([[Faction, { id: 2 }], [InWorld], ...robotInit(ROBOT, 20, 10)]);
        });
        builder.system({
          id: 'frontline_td:test.range_probe',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 0) {
              for (const id of ctx.query([Faction])) {
                if (ctx.read(Faction).id[id] === 1) {
                  observedRange = w.combat.weaponRange(ctx, id as EntityId);
                  observedInReach = w.combat.inWeaponReach(ctx, id as EntityId);
                }
              }
            }
          },
        });
      },
    });

    // Distance from turret (10,10) to robot (20.5, 10.5) minus radius (0.4) is ~9.71 > base 8, < buffed ~10.77.
    const baseW = makeWorld({ rows: FLAT, factions: [1, 2], extraModules: [rangeMod(false)] });
    let w = baseW;
    run(baseW, 5);
    expect(observedRange).toBe(baseRange);
    expect(observedInReach).toBe(false);
    expect(baseW.events(SHOT)).toHaveLength(0);

    const buffedW = makeWorld({ rows: FLAT, factions: [1, 2], extraModules: [rangeMod(true)] });
    w = buffedW;
    run(buffedW, 5);
    const snapRange = snapshotFactionStat(
      buffedW.sim.snapshot(F1),
      F1,
      WeaponRange,
      baseRange,
      TURRET.tags,
    );
    expect(observedRange).toBeGreaterThan(10);
    expect(observedRange).toBe(snapRange);
    expect(observedInReach).toBe(true);
    expect(buffedW.events(SHOT).length).toBeGreaterThan(0);
  });

  it('scales hp proportionally on temporary MaxHealth buff/remove without free-healing and never resurrects hp=0', () => {
    const BuffMod = defineModifier('frontline_td:test.temp_max_hp', MaxHealth, 'rate_bp');
    let dyingHandle = 0 as EntityHandle;
    const mod: SimModule = {
      id: 'frontline_td:test.prop_scaling',
      install(builder) {
        const buffW = builder.claimWriter(BuffMod);
        builder.onStart((ctx) => {
          // Already at 0 hp before syncMaxHealth runs: must stay 0 (never resurrected).
          dyingHandle = ctx.spawn([
            [Faction, { id: 1 }],
            [InWorld],
            [Health, { hp: 0, max: 20_000, baseMax: 20_000 }],
          ]);
        });
        builder.system({
          id: 'frontline_td:test.prop_scaling.sys',
          phase: 'orders',
          emits: [DamageIntent],
          run(ctx) {
            const h0 = w.handles[0];
            if (h0 === undefined) {
              return;
            }
            if (ctx.tick === 0) {
              // Damage robot from 50_000 -> 20_000 (40% hp) in tick 0 resolve.
              ctx.emit(DamageIntent, { target: Number(h0), amount: 30_000 });
            } else if (ctx.tick === 2) {
              // Apply +5000 rate_bp (1.5x max -> 75_000): hp scales 20_000 -> 30_000 (40%).
              ctx.addComponent(buffW, h0, { value: 5000 });
              ctx.addComponent(buffW, dyingHandle, { value: 5000 });
            } else if (ctx.tick === 4) {
              // Remove buff (1.0x max -> 50_000): hp scales 30_000 -> 20_000 (no free-heal!).
              ctx.removeComponent(buffW, h0);
            }
          },
        });
        builder.probe('frontline_td:test.dying_hp', (ctx) => {
          const id = ctx.resolve(dyingHandle);
          return id === null ? -1 : (ctx.read(Health).hp[id] ?? -1);
        });
        builder.probe('frontline_td:test.dying_max', (ctx) => {
          const id = ctx.resolve(dyingHandle);
          return id === null ? -1 : (ctx.read(Health).max[id] ?? -1);
        });
      },
    };
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [{ parts: robotInit(ROBOT, 5, 5) }],
      extraModules: [mod],
    });
    // Tick 0: resolve damages robot to 20_000 / 50_000; dying entity synced max 20_000 -> hp stays 0.
    run(w, 1);
    expect(w.inspect(0, 'frontline_td:combat')).toMatchObject({ hp: 20_000, max: 50_000 });
    expect(w.sim.probes()['frontline_td:test.dying_hp']).toBe(0);

    // Tick 2: addComponent queues at end of tick 2, takes effect in tick 3 syncMaxHealth.
    run(w, 3);
    expect(w.inspect(0, 'frontline_td:combat')).toMatchObject({ hp: 30_000, max: 75_000 });
    expect(w.sim.probes()['frontline_td:test.dying_hp']).toBe(0);
    expect(w.sim.probes()['frontline_td:test.dying_max']).toBe(30_000);

    // Tick 4: removeComponent queues at end of tick 4, takes effect in tick 5 syncMaxHealth.
    run(w, 2);
    expect(w.inspect(0, 'frontline_td:combat')).toMatchObject({ hp: 20_000, max: 50_000 });
  });

  it('save/restore preserves MaxHealth, hp, and hash across entity-scoped modifiers and mid-match spawns', () => {
    const EntityMaxMod = defineModifier('frontline_td:test.entity_max_hp', MaxHealth, 'rate_bp');
    const makeEsrMod = (): SimModule => ({
      id: 'frontline_td:test.entity_save_restore',
      install(builder) {
        const domain = builder.claimModifierDomain('frontline_td:test.esr_dom');
        const modW = builder.claimWriter(EntityMaxMod);
        builder.onStart((ctx) => {
          // Active faction buff before any spawns: 1.2x (+2000 rate_bp).
          ctx.setModifierDomain(domain, F1, [
            {
              stat: MaxHealth.id,
              op: 'rate_bp',
              value: 2000,
              source: 'frontline_td:test.vitality',
            },
          ]);
        });
        builder.system({
          id: 'frontline_td:test.esr_sys',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 1) {
              for (const id of ctx.query([Health])) {
                const h = ctx.handleOf(id as EntityId);
                if (h !== null) {
                  // Add entity-scoped +5000 rate_bp -> total +7000 rate_bp (85_000 max).
                  ctx.addComponent(modW, h, { value: 5000 });
                }
                break;
              }
            } else if (ctx.tick === 2) {
              // Newly spawned entity mid-match must pick up faction +2000 rate_bp (60_000 max).
              ctx.spawn([[Faction, { id: 1 }], [InWorld], ...robotInit(ROBOT, 8, 8)]);
            } else if (ctx.tick === 4) {
              for (const id of ctx.query([Health, EntityMaxMod])) {
                const h = ctx.handleOf(id as EntityId);
                if (h !== null) {
                  // Remove entity-scoped modifier AFTER save/restore -> returns to 60_000 max.
                  ctx.removeComponent(modW, h);
                }
              }
            }
          },
        });
        builder.probe('frontline_td:test.total_hp', (ctx) => {
          let sum = 0;
          for (const id of ctx.query([Health])) {
            sum += ctx.read(Health).hp[id] ?? 0;
          }
          return sum;
        });
        builder.probe('frontline_td:test.total_max', (ctx) => {
          let sum = 0;
          for (const id of ctx.query([Health])) {
            sum += ctx.read(Health).max[id] ?? 0;
          }
          return sum;
        });
      },
    });
    const makeOpts = () => ({
      rows: FLAT,
      factions: [1, 2],
      entities: [{ parts: robotInit(ROBOT, 5, 5) }],
      extraModules: [makeEsrMod()],
    });
    const a = makeWorld(makeOpts());
    // Run through tick 2 (ticks 0, 1, 2): entity 0 has entity mod active at tick 2,
    // and the second robot spawns at end of tick 2 (before tick 3 sync).
    run(a, 3);
    const h0 = a.handles[0] as EntityHandle;
    expect(a.sim.inspect(F1, h0)?.sections['frontline_td:combat']).toMatchObject({
      hp: 85_000,
      max: 85_000,
    });

    const saved = a.sim.serialize();
    const b = buildWorld(makeOpts());
    b.attach(restoreSimulation(b.config, b.modules, saved));

    // Continue both simulations through tick 5 (syncs late spawn at tick 3, removes entity mod at tick 4->5).
    run(a, 3);
    run(b, 3);
    expect(b.sim.hash()).toBe(a.sim.hash());
    expect(a.sim.inspect(F1, h0)?.sections['frontline_td:combat']).toMatchObject({
      hp: 60_000,
      max: 60_000,
    });
    expect(b.sim.inspect(F1, h0)?.sections['frontline_td:combat']).toMatchObject({
      hp: 60_000,
      max: 60_000,
    });
    expect(b.sim.probes()['frontline_td:test.total_hp']).toBe(120_000);
    expect(b.sim.probes()['frontline_td:test.total_max']).toBe(120_000);
  });

  it('syncs MaxHealth pre-tick-0 via onAfterStructural and scopes combat stats via bindStat', () => {
    const w = buildWorld({
      rows: FLAT,
      factions: [1],
      entities: [
        // 0: operational turret (Health + Weapon with costAmount > 0 -> all 6 combat stats).
        { parts: structureInit(TURRET, 10, 10) },
        // 1: under-construction turret (Health + UnderConstruction -> MaxHealth & DamageTaken only).
        { parts: [...structureInit(TURRET, 14, 10), [UnderConstruction]] },
        // 2: crawler (Health + Weapon with costAmount === 0 -> all combat stats except WeaponShotCost).
        { parts: robotInit(CRAWLER, 18, 10) },
        // 3: main_base (Health only, no Weapon -> MaxHealth & DamageTaken only).
        { parts: structureInit(BASE, 2, 2) },
      ],
    });
    w.modules.push({
      id: 'frontline_td:test.combat_bindstat',
      install(builder) {
        const domainW = builder.claimModifierDomain('frontline_td:test.combat_bindstat');
        builder.onStart((ctx) => {
          ctx.setModifierDomain(domainW, F1, [
            { stat: MaxHealth.id, op: 'rate_bp', value: 5000, source: 'frontline_td:test.hp' },
            { stat: DamageTaken.id, op: 'rate_bp', value: -2000, source: 'frontline_td:test.dt' },
            { stat: FireRate.id, op: 'rate_bp', value: 2000, source: 'frontline_td:test.fr' },
            { stat: AttackDamage.id, op: 'rate_bp', value: 2000, source: 'frontline_td:test.ad' },
            { stat: WeaponRange.id, op: 'rate_bp', value: 2000, source: 'frontline_td:test.wr' },
            {
              stat: WeaponShotCost.id,
              op: 'rate_bp',
              value: -2000,
              source: 'frontline_td:test.sc',
            },
          ]);
        });
      },
    });
    w.open();

    // Pre-tick-0 inspection (0 steps) already sees +50% MaxHealth on hp & max.
    expect(w.inspect(0, COMBAT_INSPECTOR_ID)).toMatchObject({
      hp: Math.floor((TURRET.hp ?? 150) * 1.5 * MILLI),
      max: Math.floor((TURRET.hp ?? 150) * 1.5 * MILLI),
    });
    expect(w.inspect(2, COMBAT_INSPECTOR_ID)).toMatchObject({
      hp: Math.floor(CRAWLER.hp * 1.5 * MILLI),
      max: Math.floor(CRAWLER.hp * 1.5 * MILLI),
    });

    const statsOf = (idx: number) =>
      new Set(
        (w.sim.inspect(F1, w.handles[idx] as EntityHandle)?.modifiers ?? []).map((m) => m.stat),
      );

    expect([...statsOf(0)].sort()).toEqual(
      [
        MaxHealth.id,
        DamageTaken.id,
        FireRate.id,
        AttackDamage.id,
        WeaponRange.id,
        WeaponShotCost.id,
      ].sort(),
    );
    expect([...statsOf(1)].sort()).toEqual([MaxHealth.id, DamageTaken.id].sort());
    expect([...statsOf(2)].sort()).toEqual(
      [MaxHealth.id, DamageTaken.id, FireRate.id, AttackDamage.id, WeaponRange.id].sort(),
    );
    expect([...statsOf(3)].sort()).toEqual([MaxHealth.id, DamageTaken.id].sort());
  });

  it('clamps overkill > 2.14e9 to Health.hp = 0 and healthFraction = 0 bp without i32 wraparound', () => {
    let observedHp = -1;
    let observedFrac = -1;
    const overkillMod: SimModule = {
      id: 'frontline_td:test.overkill',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.overkill.emit',
          phase: 'combat_intent',
          emits: [DamageIntent],
          run(ctx) {
            const h = w.handles[0];
            if (ctx.tick === 0 && h !== undefined) {
              // > 2_147_483_647 so naive i32 subtraction would wrap positive.
              ctx.emit(DamageIntent, { target: Number(h), amount: 3_000_000_000 });
            }
          },
        });
        builder.system({
          id: 'frontline_td:test.overkill.read',
          phase: 'cleanup',
          run(ctx) {
            const h = w.handles[0];
            if (ctx.tick === 0 && h !== undefined) {
              const id = ctx.resolve(h);
              if (id !== null && ctx.has(Health, id)) {
                observedHp = ctx.read(Health).hp[id] ?? -1;
                observedFrac = healthFraction(ctx, id);
              }
            }
          },
        });
      },
    };
    const w = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [{ parts: robotInit(ROBOT, 10, 10), faction: 2 }],
      extraModules: [overkillMod],
    });
    run(w, 1);
    expect(observedHp).toBe(0);
    expect(observedFrac).toBe(0);
    expect(w.events(DIED)).toHaveLength(1);
    expect(w.alive(0)).toBe(-1);
  });

  it('ignores SLOT_SITE/SLOT_EXPORT slots and clamps ammo by live CargoCapacity during combat.fire', () => {
    // Give turret a full-looking ammo slot flagged as SLOT_EXPORT and another flagged as SLOT_SITE:
    // weapon cost-gating must NOT treat export/site slots as spendable ammo.
    const exportSiteOnly = (comp: unknown, init: Record<string, number>) =>
      comp === CargoStore
        ? {
            ...init,
            amt0: 20_000,
            amt1: 0,
            cargo2: AMMO,
            baseCap2: 0,
            cap2: 10_000,
            amt2: 10_000,
            flags2: SLOT_EXPORT,
            cargo3: AMMO,
            baseCap3: 0,
            cap3: 10_000,
            amt3: 10_000,
            flags3: SLOT_SITE,
          }
        : init;
    const wExport = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, exportSiteOnly) },
        { parts: robotInit(ROBOT, 14, 10), faction: 2 },
      ],
    });
    run(wExport, 10);
    const turretShotsExport = wExport
      .events(SHOT)
      .filter((p) => (p as { from: number }).from === Number(wExport.handles[0]));
    expect(turretShotsExport).toHaveLength(0);

    // Mid-tick CargoCapacity shrink: slot holds 10_000 stored amt, but CargoCapacity drops to 500
    // (less than 1000 shot cost) before logistics syncs cap -> combat.fire must refuse to fire.
    const shrinkCapMod: SimModule = {
      id: 'frontline_td:test.shrink_cap',
      install(builder) {
        const domain = builder.claimModifierDomain('frontline_td:test.shrink_cap_dom');
        builder.onStart((ctx) => {
          ctx.setModifierDomain(domain, F1, [
            {
              stat: CargoCapacity.id,
              op: 'mult_bp',
              value: -9900, // 0.01x -> 40_000 * 0.01 = 400 < 1000 shot cost
              source: 'frontline_td:test.shrink',
            },
          ]);
        });
      },
    };
    const wShrink = makeWorld({
      rows: FLAT,
      factions: [1, 2],
      entities: [
        { parts: structureInit(TURRET, 10, 10, ammo(10_000)) },
        { parts: robotInit(ROBOT, 14, 10), faction: 2 },
      ],
      extraModules: [shrinkCapMod],
    });
    run(wShrink, 10);
    const turretShotsShrink = wShrink
      .events(SHOT)
      .filter((p) => (p as { from: number }).from === Number(wShrink.handles[0]));
    expect(turretShotsShrink).toHaveLength(0);
  });
});
