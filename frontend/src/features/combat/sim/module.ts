// Combat module (ADR 0011): acquire+fire in combat_intent, damage
// resolution in resolve, despawns in cleanup. Registered after movement
// and construction so their cleanup-phase death readers run first.
import type { EntityHandle, EntityId, FactionId } from '../../../core/index';
import { floorDiv } from '../../../core/index';
import type { ReadonlyNumberArray, SimModule, SystemContext } from '../../../kernel/index';
import { Faction, InWorld, OPERATIONAL_EXCLUDE, UnderConstruction } from '../../../kernel/index';
import { CargoCapacity, ConsumeIntent, SLOT_EXPORT, SLOT_SITE } from '../../logistics/protocol';
import { CARGO_SLOTS, CargoStore, sget } from '../../logistics/sim/index';
import { Position } from '../../movement/sim/index';
import {
  AttackDamage,
  COMBAT_INSPECTOR_ID,
  CombatDied,
  CombatShot,
  DamageIntent,
  DamageTaken,
  HealIntent,
  MaxHealth,
  WeaponRange,
  WeaponShotCost,
} from '../protocol';
import type { CombatInspection, DamagePayload, HealPayload } from '../protocol';
import { FREE_COST_CARGO, FireRate, Health, Targetable, Weapon } from './components';

// Uniform bucket-grid cell size for target lookups (cells).
const BUCKET = 4;

// The single ordered damage pipeline: base damage -> hp. Modifiers,
// armor and shields slot in here in later batches.
function applyDamage(hp: number, amount: number): number {
  return hp - amount;
}

// hp fraction in basis points; entities without Health read as full.
export function healthFraction(ctx: SystemContext, id: number): number {
  if (!ctx.has(Health, id as EntityId)) {
    return 10000;
  }
  const h = ctx.read(Health);
  const max = Math.max(1, h.max[id] ?? 1);
  return floorDiv(Math.max(0, h.hp[id] ?? 0) * 10000, max);
}

// Centre distance minus the target's hit radius.
function shotDistance(
  pos: { x: ReadonlyNumberArray; y: ReadonlyNumberArray },
  from: number,
  to: number,
  radius: number,
): number {
  const dx = (pos.x[from] ?? 0) - (pos.x[to] ?? 0);
  const dy = (pos.y[from] ?? 0) - (pos.y[to] ?? 0);
  return Math.sqrt(dx * dx + dy * dy) - radius;
}

export interface CombatModule extends SimModule {
  // Nearest hostile (relation table) Health + Targetable + InWorld + Faction
  // entity id within `radius` of (x, y), ties by entity id. Lazily rebuilds the
  // bucket grid on the first pre-movement query each tick, and combat_intent
  // unconditionally refreshes it after movement, eliminating cross-tick staleness.
  nearestHostile(
    ctx: SystemContext,
    faction: FactionId,
    x: number,
    y: number,
    radius: number,
    filter?: (id: EntityId) => boolean,
  ): EntityId | null;
  // The weapon's effective range (0 without a Weapon component).
  weaponRange(ctx: SystemContext, id: EntityId): number;
  // True when a hostile targetable is in fire range of the entity's
  // weapon — the same test the fire system uses (weapon range minus
  // the target's hit radius). Shares phase-fresh bucket rebuilding with
  // nearestHostile.
  inWeaponReach(ctx: SystemContext, id: EntityId): boolean;
}

// Resolve effective weapon range via WeaponRange stat when baseRange > 0.
function effectiveWeaponRange(ctx: SystemContext, id: EntityId, baseRange: number): number {
  return baseRange <= 0 ? 0 : ctx.stat(WeaponRange, id, baseRange);
}

interface BucketState {
  buckets: Map<number, number[]>;
  builtTick: number;
  minBucketX: number;
  maxBucketX: number;
  minBucketY: number;
  maxBucketY: number;
  bucketCount: number;
}

// Create the combat simulation module (fire, resolve, despawn, inspector).
export function createCombatModule(): CombatModule {
  // Per-SystemContext target bucket grid so shared CombatModule instances
  // never leak post-movement buckets across Simulation instances.
  const bucketStates = new WeakMap<SystemContext, BucketState>();

  function bucketState(ctx: SystemContext): BucketState {
    let st = bucketStates.get(ctx);
    if (st === undefined) {
      st = {
        buckets: new Map<number, number[]>(),
        builtTick: -1,
        minBucketX: 0,
        maxBucketX: -1,
        minBucketY: 0,
        maxBucketY: -1,
        bucketCount: 0,
      };
      bucketStates.set(ctx, st);
    }
    return st;
  }

  function rebuildBuckets(ctx: SystemContext): void {
    const st = bucketState(ctx);
    const pos = ctx.read(Position);
    for (const list of st.buckets.values()) {
      list.length = 0;
    }
    st.minBucketX = Infinity;
    st.maxBucketX = -Infinity;
    st.minBucketY = Infinity;
    st.maxBucketY = -Infinity;
    st.bucketCount = 0;
    const targets = ctx.query([Health, Targetable, Position, InWorld, Faction]);
    for (const id of targets) {
      const gx = Math.floor((pos.x[id] ?? 0) / BUCKET);
      const gy = Math.floor((pos.y[id] ?? 0) / BUCKET);
      if (gx < st.minBucketX) st.minBucketX = gx;
      if (gx > st.maxBucketX) st.maxBucketX = gx;
      if (gy < st.minBucketY) st.minBucketY = gy;
      if (gy > st.maxBucketY) st.maxBucketY = gy;
      st.bucketCount += 1;
      const key = gy * 65536 + gx;
      const list = st.buckets.get(key);
      if (list === undefined) {
        st.buckets.set(key, [id]);
      } else {
        list.push(id);
      }
    }
    st.builtTick = ctx.tick;
  }

  function findNearestHostile(
    ctx: SystemContext,
    faction: FactionId,
    x: number,
    y: number,
    radius: number,
    excludeId: number,
    filter?: (id: EntityId) => boolean,
  ): EntityId | null {
    const st = bucketState(ctx);
    if (st.bucketCount === 0) {
      return null;
    }
    const pos = ctx.read(Position);
    const fac = ctx.read(Faction);
    const tar = ctx.read(Targetable);
    const bx = Math.floor(x / BUCKET);
    const by = Math.floor(y / BUCKET);
    const reach = Math.ceil(radius / BUCKET) + 1;
    const gy0 = Math.max(st.minBucketY, by - reach);
    const gy1 = Math.min(st.maxBucketY, by + reach);
    const gx0 = Math.max(st.minBucketX, bx - reach);
    const gx1 = Math.min(st.maxBucketX, bx + reach);
    let best: EntityId | null = null;
    let bestD = Infinity;
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        for (const t of st.buckets.get(gy * 65536 + gx) ?? []) {
          const tid = t as EntityId;
          // Re-validate component membership before touching fields (ADR 0040):
          // entities may be modified or despawned between phase rebuilds.
          if (
            t === excludeId ||
            !ctx.has(Health, tid) ||
            !ctx.has(Targetable, tid) ||
            !ctx.has(InWorld, tid) ||
            !ctx.has(Faction, tid)
          ) {
            continue;
          }
          if (!ctx.isHostile(faction, (fac.id[t] ?? 0) as FactionId)) {
            continue;
          }
          if (filter !== undefined && !filter(tid)) {
            continue;
          }
          const dx = (pos.x[t] ?? 0) - x;
          const dy = (pos.y[t] ?? 0) - y;
          const d = Math.sqrt(dx * dx + dy * dy) - (tar.radius[t] ?? 0);
          if (d <= radius && (d < bestD || (d === bestD && (best === null || t < best)))) {
            bestD = d;
            best = tid;
          }
        }
      }
    }
    return best;
  }

  return {
    id: 'frontline_td:combat',

    nearestHostile(ctx, faction, x, y, radius, filter) {
      if (bucketState(ctx).builtTick !== ctx.tick) {
        rebuildBuckets(ctx);
      }
      return findNearestHostile(ctx, faction, x, y, radius, -1, filter);
    },

    weaponRange(ctx, id) {
      if (!ctx.has(Weapon, id)) {
        return 0;
      }
      return effectiveWeaponRange(ctx, id, ctx.read(Weapon).range[id] ?? 0);
    },

    inWeaponReach(ctx, id) {
      if (!ctx.has(Weapon, id)) {
        return false;
      }
      const range = effectiveWeaponRange(ctx, id, ctx.read(Weapon).range[id] ?? 0);
      if (range <= 0) {
        return false;
      }
      const pos = ctx.read(Position);
      const fac = ctx.read(Faction);
      return (
        this.nearestHostile(
          ctx,
          (fac.id[id] ?? 0) as FactionId,
          pos.x[id] ?? 0,
          pos.y[id] ?? 0,
          range,
        ) !== null
      );
    },

    install(builder) {
      const healthW = builder.claimWriter(Health);
      const weaponW = builder.claimWriter(Weapon);
      // Targetable is spawn-only metadata (hit shape from content).
      builder.ownComponent(Targetable);

      const isOperationalWeapon = (ctx: SystemContext, id: EntityId): boolean =>
        ctx.has(Weapon, id) && !ctx.has(UnderConstruction, id);
      builder.bindStat(FireRate, isOperationalWeapon);
      builder.bindStat(AttackDamage, isOperationalWeapon);
      builder.bindStat(WeaponRange, isOperationalWeapon);
      builder.bindStat(
        WeaponShotCost,
        (ctx, id) => isOperationalWeapon(ctx, id) && (ctx.read(Weapon).costAmount[id] ?? 0) > 0,
      );
      builder.bindStat(MaxHealth, (ctx, id) => ctx.has(Health, id));
      builder.bindStat(DamageTaken, (ctx, id) => ctx.has(Health, id));

      let lastSyncedTarget = -1;
      let lastStructuralRev = -1;

      function syncMaxHealth(ctx: SystemContext): void {
        const targetSync = ctx.modifierEpoch() + 1;
        const structRev = ctx.structuralRevision();
        const hasAnyEntityMod = ctx.entityModifierCount(MaxHealth) > 0;
        if (
          !hasAnyEntityMod &&
          lastSyncedTarget === targetSync &&
          lastStructuralRev === structRev
        ) {
          return;
        }
        const hR = ctx.read(Health);
        const hW = ctx.write(healthW);
        for (const id of ctx.query([Health])) {
          const eid = id as EntityId;
          const hasEntityMod = hasAnyEntityMod && ctx.hasEntityModifier(MaxHealth, eid);
          if ((hR.syncedEpoch[id] ?? 0) === targetSync && !hasEntityMod) {
            continue;
          }
          const rawBaseMax = hR.baseMax[id] ?? 0;
          const oldMax = hR.max[id] ?? 0;
          const baseMax = rawBaseMax > 0 ? rawBaseMax : oldMax;
          if (baseMax <= 0) {
            hW.syncedEpoch[id] = hasEntityMod ? 0 : targetSync;
            continue;
          }
          if (rawBaseMax <= 0) {
            hW.baseMax[id] = baseMax;
          }
          const newMax = Math.max(1, ctx.stat(MaxHealth, eid, baseMax));
          if (newMax !== oldMax) {
            const oldHp = hR.hp[id] ?? 0;
            const newHp =
              oldHp <= 0
                ? oldHp
                : oldMax > 0
                  ? Math.max(
                      1,
                      Math.min(newMax, Number((BigInt(oldHp) * BigInt(newMax)) / BigInt(oldMax))),
                    )
                  : newMax;
            hW.max[id] = newMax;
            hW.hp[id] = newHp;
          }
          hW.syncedEpoch[id] = hasEntityMod ? 0 : targetSync;
        }
        lastSyncedTarget = targetSync;
        lastStructuralRev = structRev;
      }

      builder.onAfterStructural(syncMaxHealth);

      // Acquire + fire: uniform bucket grid over hostile targetables,
      // rebuilt every tick. Keeps the current target while it stays
      // valid and in range; otherwise picks the nearest (ties by id).
      builder.system({
        id: 'frontline_td:combat.fire',
        phase: 'combat_intent',
        emits: [DamageIntent, ConsumeIntent, CombatShot],
        run(ctx) {
          syncMaxHealth(ctx);
          // Unconditionally rebuild after movement so firing uses fresh positions.
          rebuildBuckets(ctx);
          const pos = ctx.read(Position);
          const fac = ctx.read(Faction);
          const tar = ctx.read(Targetable);
          const store = ctx.read(CargoStore);
          const weapons = ctx.write(weaponW);
          const wp = ctx.read(Weapon);
          for (const id of ctx.query([Weapon, Position, Faction, InWorld], OPERATIONAL_EXCLUDE)) {
            if ((wp.readyAt[id] ?? 0) > ctx.tick) {
              continue;
            }
            const fireRateBp = Math.floor(ctx.stat(FireRate, id as EntityId, 10000));
            if (fireRateBp <= 0) {
              weapons.target[id] = 0;
              continue;
            }
            const shooterFaction = (fac.id[id] ?? 0) as FactionId;
            const range = effectiveWeaponRange(ctx, id as EntityId, wp.range[id] ?? 0);
            if (range <= 0) {
              weapons.target[id] = 0;
              continue;
            }
            const inRange = (t: number): boolean =>
              shotDistance(pos, id, t, tar.radius[t] ?? 0) <= range;
            // Keep the current target while it stays valid.
            let target: EntityId | null = ctx.resolve((wp.target[id] ?? 0) as EntityHandle);
            if (
              target !== null &&
              (!ctx.has(Health, target) ||
                !ctx.has(Targetable, target) ||
                !ctx.has(InWorld, target) ||
                !ctx.isHostile(shooterFaction, (fac.id[target] ?? 0) as FactionId) ||
                !inRange(target))
            ) {
              target = null;
            }
            if (target === null) {
              target = findNearestHostile(
                ctx,
                shooterFaction,
                pos.x[id] ?? 0,
                pos.y[id] ?? 0,
                range,
                id,
              );
            }
            weapons.target[id] = target === null ? 0 : Number(ctx.handleOf(target));
            if (target === null) {
              continue;
            }
            // Cost gating: one slot must hold the full shot cost.
            const costCargo = wp.costCargo[id] ?? 0;
            const baseCostAmount = wp.costAmount[id] ?? 0;
            const costAmount =
              costCargo !== FREE_COST_CARGO && baseCostAmount > 0
                ? Math.max(0, ctx.stat(WeaponShotCost, id as EntityId, baseCostAmount))
                : 0;
            if (costCargo !== FREE_COST_CARGO && costAmount > 0) {
              if (!ctx.has(CargoStore, id as EntityId)) {
                continue;
              }
              let affordable = false;
              for (let i = 0; i < CARGO_SLOTS; i++) {
                if (
                  sget(store, 'cargo', i, id) === costCargo &&
                  (sget(store, 'flags', i, id) & (SLOT_SITE | SLOT_EXPORT)) === 0
                ) {
                  const baseCap = sget(store, 'baseCap', i, id);
                  const liveAmt =
                    baseCap > 0
                      ? Math.min(
                          sget(store, 'amt', i, id),
                          Math.max(1, ctx.stat(CargoCapacity, id as EntityId, baseCap)),
                        )
                      : sget(store, 'amt', i, id);
                  if (liveAmt >= costAmount) {
                    affordable = true;
                    break;
                  }
                }
              }
              if (!affordable) {
                continue;
              }
            }
            const self = ctx.handleOf(id as EntityId);
            const to = ctx.handleOf(target);
            if (self === null || to === null) {
              continue;
            }
            const shotDamage = ctx.stat(AttackDamage, id as EntityId, wp.damage[id] ?? 0);
            ctx.emit(DamageIntent, { target: Number(to), amount: shotDamage });
            if (costCargo !== FREE_COST_CARGO && costAmount > 0) {
              ctx.emit(ConsumeIntent, {
                handle: Number(self),
                cargo: costCargo,
                amount: costAmount,
              });
            }
            ctx.emit(CombatShot, {
              from: Number(self),
              to: Number(to),
              x0: pos.x[id] ?? 0,
              y0: pos.y[id] ?? 0,
              x1: pos.x[target] ?? 0,
              y1: pos.y[target] ?? 0,
            });
            const baseCd = wp.cooldown[id] ?? 1;
            const effectiveCd =
              baseCd <= 0 ? 0 : Math.max(1, -floorDiv(-(baseCd * 10000), fireRateBp));
            weapons.readyAt[id] = Math.min(0xffffffff, ctx.tick + effectiveCd);
          }
        },
      });

      // Resolve: apply damage in (target id, intent order); hp <= 0 emits
      // combat.died once. Later pipeline stages (modifiers, armor,
      // shields) slot into applyDamage.
      builder.system({
        id: 'frontline_td:combat.resolve',
        phase: 'resolve',
        reads: [DamageIntent],
        emits: [CombatDied],
        run(ctx) {
          const intents = ctx.read(DamageIntent);
          if (intents.length === 0) {
            return;
          }
          const ordered = intents
            .map((p, order) => ({ id: ctx.resolve(p.target as EntityHandle), p, order }))
            .filter((e): e is { id: EntityId; p: DamagePayload; order: number } => e.id !== null)
            .sort((a, b) => a.id - b.id || a.order - b.order);
          const hp = ctx.write(healthW);
          const hpR = ctx.read(Health);
          const fac = ctx.read(Faction);
          const died = new Set<number>();
          for (const e of ordered) {
            if (!ctx.has(Health, e.id)) {
              continue;
            }
            const before = hpR.hp[e.id] ?? 0;
            if (before <= 0) {
              continue;
            }
            const baseAmount = e.p.amount;
            const effectiveAmount = baseAmount <= 0 ? 0 : ctx.stat(DamageTaken, e.id, baseAmount);
            const after = Math.max(0, applyDamage(before, effectiveAmount));
            hp.hp[e.id] = after;
            if (after <= 0 && !died.has(e.id)) {
              died.add(e.id);
              ctx.emit(CombatDied, {
                handle: Number(ctx.handleOf(e.id) ?? 0),
                faction: fac.id[e.id] ?? 0,
              });
            }
          }
        },
      });

      // Despawn the dead — combat's module registers last so this runs
      // after the other cleanup-phase combat.died readers; the queued
      // despawn order is observable through entity-id reuse.
      builder.system({
        id: 'frontline_td:combat.despawn',
        phase: 'cleanup',
        reads: [CombatDied],
        run(ctx) {
          for (const p of ctx.read(CombatDied)) {
            if (ctx.isValid(p.handle as EntityHandle)) {
              ctx.despawn(p.handle as EntityHandle);
            }
          }
        },
      });

      // Bounded progress-HP gain (runs in capture_fog, strictly after construction).
      builder.system({
        id: 'frontline_td:combat.heal',
        phase: 'capture_fog',
        reads: [HealIntent],
        run(ctx) {
          const intents = ctx.read(HealIntent);
          if (intents.length === 0) {
            return;
          }
          syncMaxHealth(ctx);
          const ordered = intents
            .map((p, order) => ({ id: ctx.resolve(p.target as EntityHandle), p, order }))
            .filter((e): e is { id: EntityId; p: HealPayload; order: number } => e.id !== null)
            .sort((a, b) => a.id - b.id || a.order - b.order);
          const hp = ctx.write(healthW);
          const hpR = ctx.read(Health);
          for (const e of ordered) {
            if (!ctx.has(Health, e.id)) {
              continue;
            }
            const before = hpR.hp[e.id] ?? 0;
            const max = hpR.max[e.id] ?? 0;
            if (before <= 0 || max <= 0 || before >= max) {
              continue;
            }
            const fromBp = Math.max(0, Math.min(10000, Math.floor(e.p.fromBp)));
            const toBp = Math.max(fromBp, Math.min(10000, Math.floor(e.p.toBp)));
            if (toBp <= fromBp) {
              continue;
            }
            const maxBig = BigInt(max);
            const gain =
              Number((maxBig * BigInt(toBp)) / 10000n) - Number((maxBig * BigInt(fromBp)) / 10000n);
            if (gain > 0) {
              hp.hp[e.id] = Math.min(max, before + gain);
            }
          }
        },
      });

      // Inspector: hp, weapon ready/target, cost cargo stock.
      builder.inspector(COMBAT_INSPECTOR_ID, (ctx, id) => {
        if (!ctx.has(Health, id) && !ctx.has(Weapon, id)) {
          return null;
        }
        const h = ctx.read(Health);
        const wp = ctx.read(Weapon);
        const store = ctx.read(CargoStore);
        const base = {
          hp: h.hp[id] ?? 0,
          max: h.max[id] ?? 0,
        };
        if (ctx.has(Weapon, id)) {
          const costCargo = wp.costCargo[id] ?? FREE_COST_CARGO;
          let costStock = 0;
          if (costCargo !== FREE_COST_CARGO && ctx.has(CargoStore, id)) {
            for (let i = 0; i < CARGO_SLOTS; i++) {
              if (sget(store, 'cargo', i, id) === costCargo) {
                costStock += sget(store, 'amt', i, id);
              }
            }
          }
          return {
            ...base,
            readyIn: Math.max(0, (wp.readyAt[id] ?? 0) - ctx.tick),
            target: wp.target[id] ?? 0,
            costCargo: costCargo === FREE_COST_CARGO ? -1 : costCargo,
            costStock,
          } satisfies CombatInspection;
        }
        return base satisfies CombatInspection;
      });
    },
  };
}
