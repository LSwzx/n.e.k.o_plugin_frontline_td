// Round 2 kernel stat & structural primitives: no-op epoch guard,
// activeEntityModCounts + structuralRevision, bindStat, onAfterStructural,
// claimWriter kernel-immutable guard, and restoreState domain validation.
import { describe, expect, it } from 'vitest';
import type { EntityHandle, EntityId, Serializable } from '../core/index';
import {
  defineEvent,
  FactionModifiersChannel,
  FactionUnlocksChannel,
  NULL_HANDLE,
  readChannel,
} from '../core/index';
import { createBuilder, finalizeBuilder } from './builder';
import { defineComponent } from './components';
import { createContext } from './context';
import { Faction, InWorld, SubjectTags, UnderConstruction } from './contracts';
import { createInternals } from './internals';
import { restoreState } from './serialize';
import { createSimulation, restoreSimulation } from './simulation';
import { defineModifier, defineStat } from './stats';
import type { ModifierDomainWriter, SimModule, UnlockDomainWriter } from './types';
import { baseConfig, F1, F2 } from './testing/helpers';

const HealthStat = defineStat('frontline_td:test.mod2.health');
const WeaponStat = defineStat('frontline_td:test.mod2.weapon');
const HealthAdd = defineModifier('frontline_td:test.mod2.health_add', HealthStat, 'add');
const HealthRate = defineModifier('frontline_td:test.mod2.health_rate', HealthStat, 'rate_bp');
const WeaponAdd = defineModifier('frontline_td:test.mod2.weapon_add', WeaponStat, 'add');
const HealthComp = defineComponent('frontline_td:test.mod2.hp', { cur: 'i32', max: 'i32' });
const TurretComp = defineComponent('frontline_td:test.mod2.turret', { dmg: 'i32' });
const DummyEvent = defineEvent<{ n: number }>('frontline_td:test.mod2.ev', 'all');

describe('kernel Round 2 stat & structural invariants', () => {
  it('no-op setModifierDomain, clearModifierDomain, and setUnlockDomain do not bump epochs', () => {
    let modWriter!: ModifierDomainWriter;
    let unlockWriter!: UnlockDomainWriter;
    let stepAction = 'noop_empty';

    const mod: SimModule = {
      id: 'frontline_td:test.mod2.noop',
      install(builder) {
        modWriter = builder.claimModifierDomain('frontline_td:test.mod2.noop_mod');
        unlockWriter = builder.claimUnlockDomain('frontline_td:test.mod2.noop_unlock');
        builder.onStart((ctx) => {
          ctx.setModifierDomain(modWriter, F1, [
            {
              stat: HealthStat.id,
              op: 'add',
              value: 10,
              source: 'frontline_td:tech.b',
              tags: ['frontline_td:role.b', 'frontline_td:role.a'],
            },
            {
              stat: HealthStat.id,
              op: 'rate_bp',
              value: 500,
              source: 'frontline_td:tech.a',
            },
          ]);
          ctx.setUnlockDomain(unlockWriter, F1, ['frontline_td:u.b', 'frontline_td:u.a']);
        });
        builder.system({
          id: 'frontline_td:test.mod2.noop.sys',
          phase: 'orders',
          run(ctx) {
            if (stepAction === 'noop_same') {
              // Unsorted + duplicate tags canonicalize to identical entries -> no bump.
              ctx.setModifierDomain(modWriter, F1, [
                {
                  stat: HealthStat.id,
                  op: 'rate_bp',
                  value: 500,
                  source: 'frontline_td:tech.a',
                },
                {
                  stat: HealthStat.id,
                  op: 'add',
                  value: 10,
                  source: 'frontline_td:tech.b',
                  tags: ['frontline_td:role.a', 'frontline_td:role.b', 'frontline_td:role.a'],
                },
              ]);
              ctx.setUnlockDomain(unlockWriter, F1, [
                'frontline_td:u.a',
                'frontline_td:u.b',
                'frontline_td:u.a',
              ]);
              ctx.clearModifierDomain(modWriter, F2);
              ctx.setModifierDomain(modWriter, F2, []);
              ctx.setUnlockDomain(unlockWriter, F2, []);
            } else if (stepAction === 'change_mod') {
              ctx.setModifierDomain(modWriter, F1, [
                {
                  stat: HealthStat.id,
                  op: 'add',
                  value: 20,
                  source: 'frontline_td:tech.b',
                },
              ]);
            } else if (stepAction === 'clear_all') {
              ctx.clearModifierDomain(modWriter);
              ctx.setUnlockDomain(unlockWriter, F1, []);
            }
          },
        });
        builder.probe('frontline_td:test.mod2.mod_epoch', (ctx) => ctx.modifierEpoch());
      },
    };

    const sim = createSimulation(
      baseConfig({ factions: [{ id: F1 }, { id: F2 }], rngStreams: [] }),
      [mod],
    );
    const snap0 = sim.snapshot(F1);
    const modChan0 = readChannel(snap0, FactionModifiersChannel);
    const unlockChan0 = readChannel(snap0, FactionUnlocksChannel);
    expect(modChan0?.epoch).toBe(1);
    expect(unlockChan0?.epoch).toBe(1);

    stepAction = 'noop_same';
    sim.step();
    const snap1 = sim.snapshot(F1);
    expect(readChannel(snap1, FactionModifiersChannel)).toBe(modChan0);
    expect(readChannel(snap1, FactionUnlocksChannel)).toBe(unlockChan0);
    expect(sim.probes()['frontline_td:test.mod2.mod_epoch']).toBe(2);

    stepAction = 'change_mod';
    sim.step();
    const snap2 = sim.snapshot(F1);
    expect(readChannel(snap2, FactionModifiersChannel)?.epoch).toBe(2);
    expect(readChannel(snap2, FactionUnlocksChannel)).toBe(unlockChan0);

    stepAction = 'clear_all';
    sim.step();
    const snap3 = sim.snapshot(F1);
    expect(readChannel(snap3, FactionModifiersChannel)?.epoch).toBe(3);
    expect(readChannel(snap3, FactionUnlocksChannel)?.epoch).toBe(2);

    // Clearing again when already empty is a no-op.
    sim.step();
    const snap4 = sim.snapshot(F1);
    expect(readChannel(snap4, FactionModifiersChannel)?.epoch).toBe(3);
    expect(readChannel(snap4, FactionUnlocksChannel)?.epoch).toBe(2);
  });

  it('isolates per-observer channel epochs for hidden enemy modifiers and enemy unlocks', () => {
    let tickStep = 0;
    const mod: SimModule = {
      id: 'frontline_td:test.mod3.obs_epoch',
      install(builder) {
        const modW = builder.claimModifierDomain('frontline_td:test.mod3.obs_mod');
        const ulW = builder.claimUnlockDomain('frontline_td:test.mod3.obs_ul');
        builder.system({
          id: 'frontline_td:test.mod3.obs_sys',
          phase: 'orders',
          run(ctx) {
            tickStep += 1;
            if (tickStep === 1) {
              // F2 secret modifier + F2 unlock: F1's view does NOT change!
              ctx.setModifierDomain(modW, F2, [
                {
                  stat: HealthStat.id,
                  op: 'add',
                  value: 99,
                  source: 'frontline_td:tech.f2_secret',
                  visibility: 'faction',
                },
              ]);
              ctx.setUnlockDomain(ulW, F2, ['frontline_td:unit.f2_only']);
            } else if (tickStep === 2) {
              // F2 public modifier + F1 unlock: F1's view DOES change!
              ctx.setModifierDomain(modW, F2, [
                {
                  stat: HealthStat.id,
                  op: 'add',
                  value: 99,
                  source: 'frontline_td:tech.f2_secret',
                  visibility: 'faction',
                },
                {
                  stat: HealthStat.id,
                  op: 'add',
                  value: 10,
                  source: 'frontline_td:tech.f2_public',
                  visibility: 'all',
                },
              ]);
              ctx.setUnlockDomain(ulW, F1, ['frontline_td:unit.f1_only']);
            }
          },
        });
      },
    };

    const sim = createSimulation(
      baseConfig({
        factions: [
          { id: F1, vision: 'fog' },
          { id: F2, vision: 'fog' },
        ],
        rngStreams: [],
      }),
      [mod],
    );
    const f1Mod0 = readChannel(sim.snapshot(F1), FactionModifiersChannel);
    const f1Ul0 = readChannel(sim.snapshot(F1), FactionUnlocksChannel);
    const f2Mod0 = readChannel(sim.snapshot(F2), FactionModifiersChannel);
    const f2Ul0 = readChannel(sim.snapshot(F2), FactionUnlocksChannel);
    expect(f1Mod0?.epoch).toBe(1);
    expect(f1Ul0?.epoch).toBe(1);
    expect(f2Mod0?.epoch).toBe(1);
    expect(f2Ul0?.epoch).toBe(1);

    // Tick 0 -> 1: only F2 secret modifier & F2 unlock changed.
    sim.step();
    const f1Mod1 = readChannel(sim.snapshot(F1), FactionModifiersChannel);
    const f1Ul1 = readChannel(sim.snapshot(F1), FactionUnlocksChannel);
    const f2Mod1 = readChannel(sim.snapshot(F2), FactionModifiersChannel);
    const f2Ul1 = readChannel(sim.snapshot(F2), FactionUnlocksChannel);
    expect(f1Mod1).toBe(f1Mod0);
    expect(f1Ul1).toBe(f1Ul0);
    expect(f1Mod1?.epoch).toBe(1);
    expect(f1Ul1?.epoch).toBe(1);
    expect(f2Mod1?.epoch).toBe(2);
    expect(f2Ul1?.epoch).toBe(2);

    // Tick 1 -> 2: F2 public modifier & F1 unlock changed -> F1 advances to epoch 2, F2's unlocks stay 2.
    sim.step();
    const f1Mod2 = readChannel(sim.snapshot(F1), FactionModifiersChannel);
    const f1Ul2 = readChannel(sim.snapshot(F1), FactionUnlocksChannel);
    const f2Mod2 = readChannel(sim.snapshot(F2), FactionModifiersChannel);
    const f2Ul2 = readChannel(sim.snapshot(F2), FactionUnlocksChannel);
    expect(f1Mod2?.epoch).toBe(2);
    expect(f1Ul2?.epoch).toBe(2);
    expect(f2Mod2?.epoch).toBe(3);
    expect(f2Ul2).toBe(f2Ul1);
  });

  it('sums domain and entity add/rate_bp with order-independent BigInt and guards modifierEpoch overflow', () => {
    const makeDomSim = (order: readonly [number, number, number]) => {
      const mod: SimModule = {
        id: 'frontline_td:test.mod3.bigint',
        install(builder) {
          const d1 = builder.claimModifierDomain('frontline_td:test.mod3.d1');
          const d2 = builder.claimModifierDomain('frontline_td:test.mod3.d2');
          const d3 = builder.claimModifierDomain('frontline_td:test.mod3.d3');
          let h: EntityHandle = NULL_HANDLE;
          builder.onStart((ctx) => {
            ctx.setModifierDomain(d1, F1, [
              { stat: HealthStat.id, op: 'add', value: order[0], source: 'frontline_td:s.a' },
            ]);
            ctx.setModifierDomain(d2, F1, [
              { stat: HealthStat.id, op: 'add', value: order[1], source: 'frontline_td:s.b' },
            ]);
            ctx.setModifierDomain(d3, F1, [
              { stat: HealthStat.id, op: 'add', value: order[2], source: 'frontline_td:s.c' },
            ]);
            h = ctx.spawn([[Faction, { id: F1 }], [InWorld], [HealthAdd, { value: 5 }]]);
          });
          builder.probe('frontline_td:test.mod3.ent', (ctx) => {
            const id = ctx.resolve(h);
            return id === null ? -1 : ctx.stat(HealthStat, id, 0);
          });
          builder.probe('frontline_td:test.mod3.fac', (ctx) => ctx.factionStat(F1, HealthStat, 0));
        },
      };
      return createSimulation(baseConfig({ rngStreams: [] }), [mod]);
    };
    const sA = makeDomSim([
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
      -Number.MAX_SAFE_INTEGER,
    ]);
    const sB = makeDomSim([
      -Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
    ]);
    expect(sA.probes()['frontline_td:test.mod3.fac']).toBe(Number.MAX_SAFE_INTEGER);
    expect(sB.probes()['frontline_td:test.mod3.fac']).toBe(Number.MAX_SAFE_INTEGER);
    expect(sA.probes()['frontline_td:test.mod3.ent']).toBe(Number.MAX_SAFE_INTEGER);
    expect(sB.probes()['frontline_td:test.mod3.ent']).toBe(Number.MAX_SAFE_INTEGER);

    // modifierEpoch >= 0xfffffffe throws RangeError instead of overflowing u32.
    const cfg = baseConfig({ rngStreams: [] });
    const baseSim = createSimulation(cfg, []);
    const baseSave = baseSim.serialize() as Record<string, Serializable>;
    const overflowMod: SimModule = {
      id: 'frontline_td:test.mod3.overflow',
      install(builder) {
        const w = builder.claimModifierDomain('frontline_td:test.mod3.ov_dom');
        builder.system({
          id: 'frontline_td:test.mod3.ov_sys',
          phase: 'orders',
          run(ctx) {
            ctx.setModifierDomain(w, F1, [
              { stat: HealthStat.id, op: 'add', value: 1, source: 'frontline_td:s.ov' },
            ]);
          },
        });
      },
    };
    const nearMax = restoreSimulation(cfg, [overflowMod], {
      ...baseSave,
      modifierEpoch: 0xfffffffe,
    });
    expect(() => {
      nearMax.step();
    }).toThrow(RangeError);
  });

  it('tracks activeEntityModCounts and structuralRevision across lifecycle and restore', () => {
    let h1: EntityHandle = NULL_HANDLE;
    let tickAction = 'idle';
    const mod: SimModule = {
      id: 'frontline_td:test.mod2.counts',
      install(builder) {
        const addW = builder.claimWriter(HealthAdd);
        const rateW = builder.claimWriter(HealthRate);
        builder.system({
          id: 'frontline_td:test.mod2.counts.sys',
          phase: 'orders',
          run(ctx) {
            if (tickAction === 'cancel_spawn') {
              const tmp = ctx.spawn([[HealthAdd, { value: 5 }]]);
              ctx.despawn(tmp);
            } else if (tickAction === 'spawn_h1') {
              h1 = ctx.spawn([[Faction, { id: F1 }], [InWorld], [HealthAdd, { value: 25 }]]);
            } else if (tickAction === 'add_rate') {
              ctx.addComponent(rateW, h1, { value: 1000 });
            } else if (tickAction === 'remove_unattached') {
              ctx.removeComponent(addW, NULL_HANDLE);
            } else if (tickAction === 'remove_add') {
              ctx.removeComponent(addW, h1);
            } else if (tickAction === 'remove_add_again') {
              ctx.removeComponent(addW, h1);
            } else if (tickAction === 'despawn_h1') {
              ctx.despawn(h1);
            }
          },
        });
        builder.probe('frontline_td:test.mod2.rev', (ctx) => ctx.structuralRevision());
        builder.probe('frontline_td:test.mod2.cnt_hp', (ctx) =>
          ctx.entityModifierCount(HealthStat),
        );
        builder.probe('frontline_td:test.mod2.h1_stat', (ctx) => {
          const id = ctx.resolve(h1);
          return id === null ? -1 : ctx.stat(HealthStat, id, 100);
        });
        builder.probe('frontline_td:test.mod2.h1_has', (ctx) => {
          const id = ctx.resolve(h1);
          return id !== null && ctx.hasEntityModifier(HealthStat, id) ? 1 : 0;
        });
      },
    };

    const cfg = baseConfig({ rngStreams: [] });
    const sim = createSimulation(cfg, [mod]);
    expect(sim.probes()['frontline_td:test.mod2.rev']).toBe(0);
    expect(sim.probes()['frontline_td:test.mod2.cnt_hp']).toBe(0);

    // Idle tick & cancelled spawn do not bump structuralRevision.
    sim.step();
    expect(sim.probes()['frontline_td:test.mod2.rev']).toBe(0);
    tickAction = 'cancel_spawn';
    sim.step();
    expect(sim.probes()['frontline_td:test.mod2.rev']).toBe(0);
    expect(sim.probes()['frontline_td:test.mod2.cnt_hp']).toBe(0);

    // Spawn with HealthAdd -> count=1, rev=1.
    tickAction = 'spawn_h1';
    sim.step();
    expect(sim.probes()['frontline_td:test.mod2.rev']).toBe(1);
    expect(sim.probes()['frontline_td:test.mod2.cnt_hp']).toBe(1);
    expect(sim.probes()['frontline_td:test.mod2.h1_stat']).toBe(125);
    expect(sim.probes()['frontline_td:test.mod2.h1_has']).toBe(1);

    // Add HealthRate -> count=2, rev=2.
    tickAction = 'add_rate';
    sim.step();
    expect(sim.probes()['frontline_td:test.mod2.rev']).toBe(2);
    expect(sim.probes()['frontline_td:test.mod2.cnt_hp']).toBe(2);
    // (100 + 25) * 1.1 = 137.5
    expect(sim.probes()['frontline_td:test.mod2.h1_stat']).toBe(137.5);

    // Save/restore preserves activeEntityModCounts via rebuildActiveEntityModCounts.
    const saved = sim.serialize();
    const restored = restoreSimulation(cfg, [mod], saved);
    expect(restored.probes()['frontline_td:test.mod2.cnt_hp']).toBe(2);
    expect(restored.probes()['frontline_td:test.mod2.h1_stat']).toBe(137.5);
    expect(restored.probes()['frontline_td:test.mod2.h1_has']).toBe(1);

    // Remove unattached (stale handle) is a structural no-op.
    tickAction = 'remove_unattached';
    sim.step();
    expect(sim.probes()['frontline_td:test.mod2.rev']).toBe(2);

    // Remove HealthAdd -> count=1, rev=3.
    tickAction = 'remove_add';
    sim.step();
    expect(sim.probes()['frontline_td:test.mod2.rev']).toBe(3);
    expect(sim.probes()['frontline_td:test.mod2.cnt_hp']).toBe(1);
    expect(sim.probes()['frontline_td:test.mod2.h1_stat']).toBe(110);

    // Removing already-removed HealthAdd does not bump rev or decrement count.
    tickAction = 'remove_add_again';
    sim.step();
    expect(sim.probes()['frontline_td:test.mod2.rev']).toBe(3);
    expect(sim.probes()['frontline_td:test.mod2.cnt_hp']).toBe(1);

    // Despawn decrements remaining attached HealthRate -> count=0, rev=4.
    tickAction = 'despawn_h1';
    sim.step();
    expect(sim.probes()['frontline_td:test.mod2.rev']).toBe(4);
    expect(sim.probes()['frontline_td:test.mod2.cnt_hp']).toBe(0);
  });

  it('filters faction modifiers in modifiersOf via builder.bindStat while preserving entity modifiers', () => {
    let bareUnit: EntityHandle = NULL_HANDLE;
    let turretUnit: EntityHandle = NULL_HANDLE;

    const mod: SimModule = {
      id: 'frontline_td:test.mod2.bind',
      install(builder) {
        const domain = builder.claimModifierDomain('frontline_td:test.mod2.bind_dom');
        builder.ownComponent(HealthComp);
        builder.ownComponent(TurretComp);
        builder.bindStat(WeaponStat, (ctx, id) => ctx.has(TurretComp, id));
        builder.onStart((ctx) => {
          ctx.setModifierDomain(domain, F1, [
            {
              stat: HealthStat.id,
              op: 'add',
              value: 50,
              source: 'frontline_td:tech.hull',
            },
            {
              stat: WeaponStat.id,
              op: 'rate_bp',
              value: 2000,
              source: 'frontline_td:tech.gunnery',
            },
          ]);
          bareUnit = ctx.spawn([
            [Faction, { id: F1 }],
            [InWorld],
            [HealthComp, { cur: 100, max: 100 }],
            [WeaponAdd, { value: 3 }],
          ]);
          turretUnit = ctx.spawn([
            [Faction, { id: F1 }],
            [InWorld],
            [HealthComp, { cur: 100, max: 100 }],
            [TurretComp, { dmg: 10 }],
          ]);
        });
      },
    };

    const sim = createSimulation(baseConfig({ rngStreams: [] }), [mod]);
    const bareMods = sim.inspect(F1, bareUnit)?.modifiers ?? [];
    // HealthStat has no bindStat -> faction modifier included; WeaponStat bound to TurretComp ->
    // faction WeaponStat excluded on bareUnit, while entity-level WeaponAdd is preserved!
    expect(bareMods).toEqual([
      {
        stat: HealthStat.id,
        source: 'frontline_td:tech.hull',
        op: 'add',
        value: 50,
        scope: 'faction',
      },
      { stat: WeaponStat.id, source: WeaponAdd.id, op: 'add', value: 3, scope: 'entity' },
    ]);
    const turretMods = sim.inspect(F1, turretUnit)?.modifiers ?? [];
    expect(turretMods).toEqual([
      {
        stat: HealthStat.id,
        source: 'frontline_td:tech.hull',
        op: 'add',
        value: 50,
        scope: 'faction',
      },
      {
        stat: WeaponStat.id,
        source: 'frontline_td:tech.gunnery',
        op: 'rate_bp',
        value: 2000,
        scope: 'faction',
      },
    ]);
  });

  it('runs onAfterStructural in createSimulation and stepOnce (not restore), with strict guards', () => {
    let afterCalls = 0;
    let h: EntityHandle = NULL_HANDLE;
    const mod: SimModule = {
      id: 'frontline_td:test.mod2.after',
      install(builder) {
        const hpW = builder.claimWriter(HealthComp);
        const modDomain = builder.claimModifierDomain('frontline_td:test.mod2.after_mod');
        const unlockDomain = builder.claimUnlockDomain('frontline_td:test.mod2.after_unlock');

        builder.onStart((ctx) => {
          h = ctx.spawn([[Faction, { id: F1 }], [InWorld], [HealthComp, { cur: 100, max: 100 }]]);
          ctx.setModifierDomain(modDomain, F1, [
            { stat: HealthStat.id, op: 'add', value: 50, source: 'frontline_td:tech.hp' },
          ]);
          ctx.setUnlockDomain(unlockDomain, F1, ['frontline_td:u.hp']);
        });

        builder.onAfterStructural((ctx) => {
          afterCalls += 1;
          // Allowed operations: read(Component), write, has, query, stat, factionStat, epochs, tagsOf, isUnlocked.
          expect(ctx.isUnlocked(F1, 'frontline_td:u.hp')).toBe(true);
          expect(ctx.modifierEpoch()).toBeGreaterThanOrEqual(2);
          expect(ctx.structuralRevision()).toBeGreaterThanOrEqual(0);
          expect(ctx.entityModifierCount(HealthStat)).toBe(0);
          expect(ctx.factionStat(F1, HealthStat, 100)).toBe(150);
          const hp = ctx.write(hpW);
          for (const rawId of ctx.query([HealthComp])) {
            const id = rawId as EntityId;
            expect(ctx.has(HealthComp, id)).toBe(true);
            expect(ctx.tagsOf(id)).toEqual([]);
            const newMax = ctx.stat(HealthStat, id, 100);
            hp.max[id] = newMax;
            hp.cur[id] = newMax;
          }

          // Forbidden operations inside onAfterStructural.
          expect(() => {
            ctx.spawn([[InWorld]]);
          }).toThrow(/onAfterStructural/);
          expect(() => {
            ctx.despawn(h);
          }).toThrow(/onAfterStructural/);
          expect(() => {
            ctx.addComponent(hpW, h);
          }).toThrow(/onAfterStructural/);
          expect(() => {
            ctx.removeComponent(hpW, h);
          }).toThrow(/onAfterStructural/);
          expect(() => {
            ctx.emit(DummyEvent, { n: 1 });
          }).toThrow(/onAfterStructural/);
          expect(() => {
            ctx.read(DummyEvent);
          }).toThrow(/onAfterStructural/);
          expect(() => {
            ctx.schedule('frontline_td:x.y', 1, null, []);
          }).toThrow(/onAfterStructural/);
          expect(() => {
            ctx.reject('no');
          }).toThrow(/onAfterStructural/);
          expect(() => {
            ctx.setModifierDomain(modDomain, F1, []);
          }).toThrow(/onAfterStructural/);
          expect(() => {
            ctx.clearModifierDomain(modDomain);
          }).toThrow(/onAfterStructural/);
          expect(() => {
            ctx.setUnlockDomain(unlockDomain, F1, []);
          }).toThrow(/onAfterStructural/);
        });

        builder.probe('frontline_td:test.mod2.after_max', (ctx) => {
          const id = ctx.resolve(h);
          return id === null ? -1 : (ctx.read(HealthComp).max[id] ?? -1);
        });
      },
    };

    const cfg = baseConfig({ rngStreams: [] });
    const sim = createSimulation(cfg, [mod]);
    expect(afterCalls).toBe(1);
    expect(sim.probes()['frontline_td:test.mod2.after_max']).toBe(150);

    sim.step();
    expect(afterCalls).toBe(2);

    const saved = sim.serialize();
    const callsBeforeRestore = afterCalls;
    const restored = restoreSimulation(cfg, [mod], saved);
    // restoreSimulation must NOT run onAfterStructural.
    expect(afterCalls).toBe(callsBeforeRestore);
    expect(restored.probes()['frontline_td:test.mod2.after_max']).toBe(150);
  });

  it('forbids claimWriter on Faction, InWorld, and SubjectTags while allowing UnderConstruction', () => {
    for (const ref of [Faction, InWorld, SubjectTags]) {
      const m: SimModule = {
        id: 'frontline_td:test.mod2.immut',
        install(builder) {
          builder.claimWriter(ref);
        },
      };
      expect(() => createSimulation(baseConfig({ rngStreams: [] }), [m])).toThrow(
        /kernel-immutable/,
      );
    }
    const ucMod: SimModule = {
      id: 'frontline_td:test.mod2.uc',
      install(builder) {
        builder.claimWriter(UnderConstruction);
      },
    };
    expect(() => createSimulation(baseConfig({ rngStreams: [] }), [ucMod])).not.toThrow();
  });

  it('validates modifierDomains and unlockDomains during restoreState', () => {
    const cfg = baseConfig({ rngStreams: [] });
    const sim = createSimulation(cfg, []);
    const baseSave = sim.serialize() as Record<string, Serializable>;

    const restoreWith = (overrides: Record<string, unknown>) => {
      const internals = createInternals(cfg);
      createContext(internals);
      const b = createBuilder(internals, 'frontline_td:test.mod2.val');
      b.claimModifierDomain('frontline_td:test.mod2.dom');
      b.claimUnlockDomain('frontline_td:test.mod2.ul');
      finalizeBuilder(internals);
      restoreState(internals, { ...baseSave, ...overrides } as Serializable);
    };

    expect(() => {
      restoreWith({ modifierDomains: { 'frontline_td:unknown_dom': {} } });
    }).toThrow(/unknown modifier domain/);
    expect(() => {
      restoreWith({ modifierDomains: { 'frontline_td:test.mod2.dom': { '99': [] } } });
    }).toThrow(/unknown faction/);
    expect(() => {
      restoreWith({
        modifierDomains: {
          'frontline_td:test.mod2.dom': {
            '1': [
              {
                domain: 'frontline_td:test.mod2.dom',
                stat: 'frontline_td:nonexistent_stat',
                op: 'add',
                value: 1,
                source: 'frontline_td:s',
                tags: [],
                visibility: 'all',
              },
            ],
          },
        },
      });
    }).toThrow(/unknown stat/);
    expect(() => {
      restoreWith({
        modifierDomains: {
          'frontline_td:test.mod2.dom': {
            '1': [
              {
                domain: 'frontline_td:test.mod2.dom',
                stat: HealthStat.id,
                op: 'bogus',
                value: 1,
                source: 'frontline_td:s',
                tags: [],
                visibility: 'all',
              },
            ],
          },
        },
      });
    }).toThrow(/invalid op/);
    expect(() => {
      restoreWith({
        modifierDomains: {
          'frontline_td:test.mod2.dom': {
            '1': [
              {
                domain: 'frontline_td:test.mod2.dom',
                stat: HealthStat.id,
                op: 'add',
                value: 1,
                source: 'frontline_td:s',
                tags: 'not-array',
                visibility: 'all',
              },
            ],
          },
        },
      });
    }).toThrow(/invalid tags/);
    expect(() => {
      restoreWith({
        modifierDomains: {
          'frontline_td:test.mod2.dom': {
            '1': [
              {
                domain: 'frontline_td:test.mod2.dom',
                stat: HealthStat.id,
                op: 'add',
                value: 1,
                source: 'frontline_td:s',
                tags: [],
                visibility: 'secret',
              },
            ],
          },
        },
      });
    }).toThrow(/invalid visibility/);
    expect(() => {
      restoreWith({ unlockDomains: { 'frontline_td:unknown_ul': {} } });
    }).toThrow(/unknown unlock domain/);
    expect(() => {
      restoreWith({ unlockDomains: { 'frontline_td:test.mod2.ul': { '99': [] } } });
    }).toThrow(/unknown faction/);

    // Tick, epoch, tagSets, domain mismatch, value/source/unlock validation.
    expect(() => {
      restoreWith({ tick: -1 });
    }).toThrow(RangeError);
    expect(() => {
      restoreWith({ tick: 1.5 });
    }).toThrow(RangeError);
    expect(() => {
      restoreWith({ modifierEpoch: -1 });
    }).toThrow(RangeError);
    expect(() => {
      restoreWith({ modifierEpoch: 0xffffffff });
    }).toThrow(RangeError);
    expect(() => {
      restoreWith({ unlockEpoch: -1 });
    }).toThrow(RangeError);

    expect(() => {
      restoreWith({ tagSets: [] });
    }).toThrow(/tagSets/);
    expect(() => {
      restoreWith({ tagSets: [['frontline_td:a.b']] });
    }).toThrow(/tagSets\[0\]/);
    expect(() => {
      restoreWith({ tagSets: [[], []] });
    }).toThrow(/non-empty/);
    expect(() => {
      restoreWith({ tagSets: [[], ['bad_tag']] });
    }).toThrow(/invalid tag id/);
    expect(() => {
      restoreWith({ tagSets: [[], ['frontline_td:z', 'frontline_td:a']] });
    }).toThrow(/sorted/);
    expect(() => {
      restoreWith({ tagSets: [[], ['frontline_td:a', 'frontline_td:a']] });
    }).toThrow(/sorted/);
    expect(() => {
      restoreWith({ tagSets: [[], ['frontline_td:a'], ['frontline_td:a']] });
    }).toThrow(/duplicates/);

    // Out-of-range SubjectTags.id on live entity is rejected.
    expect(() => {
      restoreWith({
        entities: {
          maxId: 1,
          alive: [1],
          free: [],
          generations: [0, 0],
          data: { '1': { [SubjectTags.id]: { id: 1 } } },
        },
      });
    }).toThrow(/out-of-range tagSetId/);

    // Mismatched entry.domain, non-safe-integer value, bad source, bad unlock id.
    expect(() => {
      restoreWith({
        modifierDomains: {
          'frontline_td:test.mod2.dom': {
            '1': [
              {
                domain: 'frontline_td:other',
                stat: HealthStat.id,
                op: 'add',
                value: 1,
                source: 'frontline_td:s',
                tags: [],
                visibility: 'all',
              },
            ],
          },
        },
      });
    }).toThrow(/mismatched domain/);
    expect(() => {
      restoreWith({
        modifierDomains: {
          'frontline_td:test.mod2.dom': {
            '1': [
              {
                domain: 'frontline_td:test.mod2.dom',
                stat: HealthStat.id,
                op: 'add',
                value: 1.5,
                source: 'frontline_td:s',
                tags: [],
                visibility: 'all',
              },
            ],
          },
        },
      });
    }).toThrow(RangeError);
    expect(() => {
      restoreWith({
        modifierDomains: {
          'frontline_td:test.mod2.dom': {
            '1': [
              {
                domain: 'frontline_td:test.mod2.dom',
                stat: HealthStat.id,
                op: 'add',
                value: 1,
                source: 'bad_source',
                tags: [],
                visibility: 'all',
              },
            ],
          },
        },
      });
    }).toThrow(/invalid modifier source/);
    expect(() => {
      restoreWith({
        unlockDomains: {
          'frontline_td:test.mod2.ul': { '1': ['bad_unlock'] },
        },
      });
    }).toThrow(/invalid unlock id/);

    // Empty [] faction entries are omitted cleanly without leaving stale empty entries.
    const emptyCfg = baseConfig({ rngStreams: [] });
    const internals = createInternals(emptyCfg);
    createContext(internals);
    const b = createBuilder(internals, 'frontline_td:test.mod2.empty_omit');
    b.claimModifierDomain('frontline_td:test.mod2.dom');
    b.claimUnlockDomain('frontline_td:test.mod2.ul');
    finalizeBuilder(internals);
    restoreState(internals, {
      ...baseSave,
      modifierDomains: { 'frontline_td:test.mod2.dom': { '1': [] } },
      unlockDomains: { 'frontline_td:test.mod2.ul': { '1': [] } },
    });
    expect(internals.modifierDomains.size).toBe(0);
    expect(internals.unlockDomains.size).toBe(0);
  });

  it('validates and auto-grows generations when maxId exceeds initialEntityCapacity', () => {
    const smallCfg = baseConfig({ initialEntityCapacity: 4, rngStreams: [] });
    const sim = createSimulation(smallCfg, []);
    const baseSave = sim.serialize() as Record<string, Serializable>;

    expect(() => {
      restoreSimulation(smallCfg, [], {
        ...baseSave,
        entities: { maxId: 2, alive: [1, 2], free: [], generations: [0, 0], data: {} },
      });
    }).toThrow(/generations length/);
    expect(() => {
      restoreSimulation(smallCfg, [], {
        ...baseSave,
        entities: { maxId: 1, alive: [1], free: [], generations: [0, -1], data: {} },
      });
    }).toThrow(RangeError);

    // Spawn > initialEntityCapacity entities on source sim, recycle, save, and restore onto smallCfg.
    const spawned: EntityHandle[] = [];
    const mod: SimModule = {
      id: 'frontline_td:test.mod3.grow',
      install(builder) {
        builder.onStart((ctx) => {
          for (let k = 0; k < 10; k++) {
            spawned.push(ctx.spawn([[InWorld]]));
          }
        });
        builder.system({
          id: 'frontline_td:test.mod3.grow.sys',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 0) {
              for (const h of spawned.slice(0, 4)) {
                ctx.despawn(h);
              }
            } else if (ctx.tick === 1) {
              ctx.spawn([[InWorld]]);
            }
          },
        });
        builder.probe('frontline_td:test.mod3.grow.gen9', (ctx) =>
          ctx.resolve(spawned[9] ?? NULL_HANDLE) !== null ? 1 : 0,
        );
      },
    };
    const simA = createSimulation(smallCfg, [mod]);
    simA.step();
    simA.step();
    const saved = simA.serialize();
    const simB = restoreSimulation(smallCfg, [mod], saved);
    expect(simB.hash()).toBe(simA.hash());
    expect(simB.probes()['frontline_td:test.mod3.grow.gen9']).toBe(1);
    simA.step();
    simB.step();
    expect(simB.hash()).toBe(simA.hash());
  });
});
