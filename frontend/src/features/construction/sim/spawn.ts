// Entity spawn helpers shared by the commands and systems: sites,
// blueprints, salvage piles, plus the placement gate used both to accept
// a start and to report a waiting reason.
import type { ResolvedStructure } from '../../../content/index';
import type { EntityHandle, EntityId, FactionId } from '../../../core/index';
import { MILLI, handleId } from '../../../core/index';
import type { SpawnInit, SystemContext, VisibilityQuery } from '../../../kernel/index';
import { Faction, InWorld, SubjectTags, UnderConstruction } from '../../../kernel/index';
import {
  CARGO_SLOTS,
  CargoStore,
  EMPTY_CARGO,
  exportStoreInit,
  sget,
} from '../../logistics/sim/index';
import { SLOT_SITE } from '../../logistics/protocol';
import { Mover, Position } from '../../movement/sim/index';
import { SITE_START_HP_BP } from '../../combat/protocol';
import { BuildCost, WAITING_NONE } from '../protocol';
import {
  Blueprint,
  Construction,
  Core,
  MODE_BUILD,
  ORIGIN_MANUAL,
  Ruin,
  Salvage,
  Structure,
} from './components';
import type { ConstructionEnv } from './env';
import {
  footprintCells,
  freeReservation,
  ownStructureAt,
  placementRule,
  placementView,
  setFootprintBlocked,
} from './env';
import { checkFootprint, checkRange } from '../rules/index';

export type StructurePhase = 'site' | 'complete';

// Spawn a structure entity in one phase with all injected parts. Sites
// block their footprint immediately; complete structures do too (start
// structures and instant completion paths alike).
export function spawnStructure(
  env: ConstructionEnv,
  ctx: SystemContext,
  faction: FactionId,
  kind: ResolvedStructure,
  x: number,
  y: number,
  phase: StructurePhase,
  // Optional overrides: capture rebuilds supply rebuildTicks, freeSite / costScaleBp,
  // and startHpBp because captured ruins can spawn tougher half-built sites.
  opts?: { totalTicks?: number; freeSite?: boolean; costScaleBp?: number; startHpBp?: number },
): EntityHandle {
  const paidCostBp =
    opts?.freeSite === true
      ? 0
      : opts?.costScaleBp !== undefined
        ? opts.costScaleBp
        : ctx.factionStat(faction, BuildCost, 10000, kind.tags);
  const siteTicks = Math.max(1, opts?.totalTicks ?? kind.build?.timeTicks ?? 1);
  const total = Math.min(2_000_000_000, siteTicks * MILLI);
  const startHpBp = opts?.startHpBp ?? SITE_START_HP_BP;
  const init: SpawnInit = [
    [Faction, { id: faction }],
    [InWorld],
    [SubjectTags, { id: ctx.internTags(kind.tags) }],
    [Structure, { kind: kind.index, x, y, paidCostBp }],
    ...env.parts.flatMap((p) => p(kind, x, y, phase, ctx.tick, paidCostBp, startHpBp)),
    ...(phase === 'complete' && kind.core === true ? ([[Core]] as const) : []),
    ...(phase === 'site'
      ? ([
          [UnderConstruction],
          [Construction, { progress: 0, total, mode: MODE_BUILD, startHpBp }],
        ] as const)
      : []),
  ];
  const handle = ctx.spawn(init);
  setFootprintBlocked(env, kind, x, y, true);
  return handle;
}

// Spawn a ruin over the footprint of a capture structure:
// Structure + InWorld + Ruin tag + capture's injected parts; no Faction
// (ownership is only established by rebuilding). The footprint is
// immediately marked blocked (handles both dead outposts and initial neutral ruins).
export function spawnRuin(
  env: ConstructionEnv,
  ctx: SystemContext,
  kind: ResolvedStructure,
  x: number,
  y: number,
): EntityHandle {
  const handle = ctx.spawn([
    [InWorld],
    [Structure, { kind: kind.index, x, y, paidCostBp: 0 }],
    [Ruin],
    [Position, { x: x + kind.footprint.w / 2, y: y + kind.footprint.h / 2 }],
    ...env.ruinParts.flatMap((p) => p(kind, x, y)),
  ]);
  setFootprintBlocked(env, kind, x, y, true);
  return handle;
}

// Spawn a blueprint (Faction + SubjectTags + Blueprint) and reserve its cells.
export function spawnBlueprint(
  env: ConstructionEnv,
  ctx: SystemContext,
  faction: FactionId,
  kind: ResolvedStructure,
  x: number,
  y: number,
  opts?: { activated?: number; orderTick?: number; origin?: number; waitingReason?: number },
): EntityHandle {
  const handle = ctx.spawn([
    [Faction, { id: faction }],
    [SubjectTags, { id: ctx.internTags(kind.tags) }],
    [
      Blueprint,
      {
        kind: kind.index,
        x,
        y,
        activated: opts?.activated ?? 0,
        orderTick: opts?.orderTick ?? 0,
        origin: opts?.origin ?? ORIGIN_MANUAL,
        waitingReason: opts?.waitingReason ?? WAITING_NONE,
      },
    ],
  ]);
  const id = handleId(handle);
  let map = env.reservations.get(faction);
  if (map === undefined) {
    map = new Map<number, number>();
    env.reservations.set(faction, map);
  }
  footprintCells(kind, x, y, (cell) => map.set(cell, id + 1), env.terrain.width);
  return handle;
}

// Any mover's Position inside the footprint rect blocks placement and
// blueprint starts. Blueprints create no blockers themselves.
export function moversInside(
  ctx: SystemContext,
  kind: ResolvedStructure,
  x: number,
  y: number,
): boolean {
  const pos = ctx.read(Position);
  const x1 = x + kind.footprint.w;
  const y1 = y + kind.footprint.h;
  for (const id of ctx.query([Mover, Position])) {
    const px = pos.x[id] ?? 0;
    const py = pos.y[id] ?? 0;
    if (px >= x && px < x1 && py >= y && py < y1) {
      return true;
    }
  }
  return false;
}

export type WaitingReason =
  | 'unexplored'
  | 'no_vision'
  | 'not_covered'
  | 'not_connected'
  | 'hostile_zone'
  | 'occupied'
  | 'reserved'
  | 'units_in_way'
  | 'terrain'
  | null;

export function visibleRect(
  visible: VisibilityQuery,
  ctx: SystemContext,
  observer: FactionId,
  x: number,
  y: number,
  w: number,
  h: number,
): boolean {
  for (let cy = y; cy < y + h; cy++) {
    for (let cx = x; cx < x + w; cx++) {
      if (visible(ctx, observer, cx, cy)) {
        return true;
      }
    }
  }
  return false;
}

function allVisibleRect(
  visible: VisibilityQuery,
  ctx: SystemContext,
  observer: FactionId,
  x: number,
  y: number,
  w: number,
  h: number,
): boolean {
  for (let cy = y; cy < y + h; cy++) {
    for (let cx = x; cx < x + w; cx++) {
      if (!visible(ctx, observer, cx, cy)) {
        return false;
      }
    }
  }
  return true;
}

export function visibleOrKnownOccupied(
  env: ConstructionEnv,
  ctx: SystemContext,
  observer: FactionId,
  kind: ResolvedStructure,
  x: number,
  y: number,
  visible: VisibilityQuery,
): boolean {
  for (let dy = 0; dy < kind.footprint.h; dy++) {
    for (let dx = 0; dx < kind.footprint.w; dx++) {
      const cx = x + dx;
      const cy = y + dy;
      if (visible(ctx, observer, cx, cy)) {
        if (env.terrain.blocked(cx, cy)) {
          return true;
        }
      } else if (
        ownStructureAt(env, ctx, observer, cx, cy, false) ||
        (env.rememberedOccupied?.(ctx, observer, cx, cy) ?? false)
      ) {
        return true;
      }
    }
  }
  return false;
}

function visibleMoverInside(
  ctx: SystemContext,
  observer: FactionId,
  kind: ResolvedStructure,
  x: number,
  y: number,
  visible: VisibilityQuery,
): boolean {
  const pos = ctx.read(Position);
  const fac = ctx.read(Faction);
  const x1 = x + kind.footprint.w;
  const y1 = y + kind.footprint.h;
  for (const id of ctx.query([Mover, Position])) {
    const px = pos.x[id] ?? 0;
    const py = pos.y[id] ?? 0;
    if (px >= x && px < x1 && py >= y && py < y1) {
      if (
        (ctx.has(Faction, id as EntityId) && (fac.id[id] ?? 0) === observer) ||
        visible(ctx, observer, Math.floor(px), Math.floor(py))
      ) {
        return true;
      }
    }
  }
  return false;
}

// Mask dynamic blockers in fogged footprint cells so partial-fog or out-of-sight
// waiting blueprints never leak hidden enemy structures or units.
export function sanitizeWaitingReason(
  env: ConstructionEnv,
  ctx: SystemContext,
  observer: FactionId,
  kind: ResolvedStructure,
  x: number,
  y: number,
  rawReason: string | null,
  visible?: VisibilityQuery,
): string | null {
  if (rawReason === null || visible === undefined) {
    return rawReason;
  }
  if (!visibleRect(visible, ctx, observer, x, y, kind.footprint.w, kind.footprint.h)) {
    return rawReason === 'unexplored' ? 'unexplored' : 'no_vision';
  }
  if (
    rawReason === 'occupied' &&
    !allVisibleRect(visible, ctx, observer, x, y, kind.footprint.w, kind.footprint.h) &&
    !visibleOrKnownOccupied(env, ctx, observer, kind, x, y, visible)
  ) {
    return 'no_vision';
  }
  if (
    rawReason === 'units_in_way' &&
    !allVisibleRect(visible, ctx, observer, x, y, kind.footprint.w, kind.footprint.h) &&
    !visibleMoverInside(ctx, observer, kind, x, y, visible)
  ) {
    return 'no_vision';
  }
  return rawReason;
}

// Can a build start here for this faction? Returns null when it can, or
// the first blocking reason (footprint, then range, then movers).
// `exceptId` ignores that blueprint's own reservation.
export function buildBlocker(
  env: ConstructionEnv,
  ctx: SystemContext,
  faction: FactionId,
  kind: ResolvedStructure,
  x: number,
  y: number,
  exceptId = -1,
): WaitingReason {
  const rule = placementRule(kind);
  const view = placementView(env, ctx, faction, exceptId);
  const fc = checkFootprint(rule, x, y, view);
  if (fc !== 'ok') {
    if (fc === 'unexplored') {
      return 'unexplored';
    }
    if (fc === 'occupied') {
      return 'occupied';
    }
    if (fc === 'reserved') {
      return 'reserved';
    }
    // out_of_bounds / terrain / uneven / needs_deposit all surface as
    // 'terrain' waiting reasons.
    return 'terrain';
  }
  const rc = checkRange(rule, x, y, view);
  if (rc !== 'ok') {
    return rc;
  }
  return moversInside(ctx, kind, x, y) ? 'units_in_way' : null;
}

// The delivered-material progress cap shared by structure sites and road
// segments: total * delivered / required across the site slots.
export function deliveredAllowed(ctx: SystemContext, id: number, total: number): number {
  let required = 0;
  let delivered = 0;
  if (ctx.has(CargoStore, id as EntityId)) {
    const store = ctx.read(CargoStore);
    for (let i = 0; i < CARGO_SLOTS; i++) {
      if ((sget(store, 'flags', i, id) & SLOT_SITE) !== 0) {
        required += sget(store, 'cap', i, id);
        delivered += sget(store, 'amt', i, id);
      }
    }
  }
  return required > 0 ? Number((BigInt(total) * BigInt(delivered)) / BigInt(required)) : total;
}

// Refund slots for a cancelled site: every delivered site-slot amount.
export function siteRefund(ctx: SystemContext, id: number): { cargo: number; milli: number }[] {
  const out = new Map<number, number>();
  if (!ctx.has(CargoStore, id as EntityId)) {
    return [];
  }
  const store = ctx.read(CargoStore);
  for (let i = 0; i < CARGO_SLOTS; i++) {
    const amt = sget(store, 'amt', i, id);
    const cargo = sget(store, 'cargo', i, id);
    if (cargo !== EMPTY_CARGO && amt > 0) {
      out.set(cargo, (out.get(cargo) ?? 0) + amt);
    }
  }
  return [...out.entries()].sort((a, b) => a[0] - b[0]).map(([cargo, milli]) => ({ cargo, milli }));
}

// Spawn a salvage pile: export slots carry the refund home. Skipped when
// the refund is all zero.
export function spawnSalvage(
  ctx: SystemContext,
  faction: FactionId,
  x: number,
  y: number,
  refunds: readonly { cargo: number; milli: number }[],
): EntityHandle | null {
  const nonzero = refunds.filter((r) => r.milli > 0).slice(0, CARGO_SLOTS);
  if (nonzero.length === 0) {
    return null;
  }
  return ctx.spawn([
    [Faction, { id: faction }],
    [InWorld],
    [Position, { x, y }],
    [Salvage],
    [CargoStore, exportStoreInit(nonzero, ctx.tick)],
  ]);
}

// Despawn a blueprint and release its cell reservation.
export function removeBlueprint(
  env: ConstructionEnv,
  ctx: SystemContext,
  id: number,
  handle: EntityHandle,
): void {
  const bp = ctx.read(Blueprint);
  const fac = ctx.read(Faction);
  const kind = env.db.structures.byIndex(bp.kind[id] ?? 0);
  if (kind !== undefined) {
    freeReservation(env, (fac.id[id] ?? 0) as FactionId, kind, bp.x[id] ?? 0, bp.y[id] ?? 0, id);
  }
  ctx.despawn(handle);
}
