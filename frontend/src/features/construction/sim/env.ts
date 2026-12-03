// Shared construction module state: the injected dependencies, component
// writers and the serialized per-faction blueprint reservation map
// (cell -> blueprint entity id + 1, so 0 can mean "no reservation").
import type { ContentDb, ResolvedStructure } from '../../../content/index';
import type { EntityId, FactionId, Serializable } from '../../../core/index';
import type {
  ComponentWriter,
  SpawnInit,
  SystemContext,
  VisibilityQuery,
} from '../../../kernel/index';
import { Faction, InWorld, UnderConstruction } from '../../../kernel/index';
import type { TerrainApi } from '../../terrain/sim/index';
import { Construction, MODE_DEMOLISH, Structure } from './components';
import type { RoadSegmentDesc } from '../protocol';
import type { PlacementRule, PlacementView } from '../rules/index';

// Injected structure spawn-part factories (logistics contributes node +
// store parts; later batches add theirs).
export type StructurePartsFn = (
  kind: ResolvedStructure,
  x: number,
  y: number,
  phase: 'site' | 'complete',
  tick: number,
  costScaleBp?: number,
  startHpBp?: number,
) => SpawnInit;

// Injected road-segment spawn parts (logistics site slots + FixedAttach,
// combat Health + Targetable); same pattern as structureParts.
export type RoadSegmentPartsFn = (desc: RoadSegmentDesc, tick: number) => SpawnInit;

// Injected ruin spawn parts (capture contributes its progress
// component); ruins are spawned by construction on capture-structure
// death and carry no Faction.
export type RuinPartsFn = (kind: ResolvedStructure, x: number, y: number) => SpawnInit;

// The upgrade query result logistics hands back (structural mirror of
// its public LinkPath).
interface LinkPathResult {
  link: number;
  cells: number[];
  cum: number[];
  roads: number[];
  upstream: number;
  nodeA: number;
  nodeB: number;
}

// Read-only logistics queries used by placement (no internals import).
export interface LogisticsQueries {
  covered(ctx: SystemContext, faction: FactionId, x: number, y: number): boolean;
  connectsToNetwork(
    ctx: SystemContext,
    faction: FactionId,
    footprint: { x: number; y: number; w: number; h: number },
    connect: number,
  ): boolean;
  // Link polyline between two node handles, upstream -> downstream
  // (null when not linked).
  linkPath(ctx: SystemContext, faction: FactionId, a: number, b: number): LinkPathResult | null;
  // Pave cells at `level` in the road layer (never lowers).
  pave(cells: readonly { x: number; y: number }[], level: number): void;
}

// A serialized road project: pave `cells` in segment order, one live
// segment at a time, from the upstream (warehouse) side.
export interface RoadProject {
  faction: number;
  level: number;
  // Cells left to pave when the order was accepted (upstream -> down).
  cells: number[];
  // Path cost from the upstream node to each cell (parallel to cells).
  cum: number[];
  // Index of the next segment to spawn.
  next: number;
  // Live segment handle (0 while the next segment is pending).
  segment: number;
  // Upstream node handle (FixedAttach target of each segment).
  upstream: number;
  // Endpoint node entity ids (lo < hi) for dedupe.
  a: number;
  b: number;
}

export interface ConstructionEnv {
  db: ContentDb;
  terrain: TerrainApi;
  logistics: LogisticsQueries;
  parts: readonly StructurePartsFn[];
  groundCls: number;
  structureW: ComponentWriter<{ kind: 'u16'; x: 'u16'; y: 'u16'; paidCostBp: 'u32' }>;
  constructionW: ComponentWriter<{
    progress: 'u32';
    total: 'u32';
    mode: 'u8';
    startHpBp: 'u16';
  }>;
  blueprintW: ComponentWriter<{
    kind: 'u16';
    x: 'u16';
    y: 'u16';
    activated: 'u8';
    orderTick: 'u32';
    origin: 'u8';
    waitingReason: 'u8';
  }>;
  ucW: ComponentWriter<Record<string, never>>;
  coreW: ComponentWriter<Record<string, never>>;
  visible?: VisibilityQuery;
  explored?: VisibilityQuery;
  rememberedOccupied?: VisibilityQuery;
  // faction -> cell -> blueprint entity id + 1.
  reservations: Map<number, Map<number, number>>;
  // Entities whose demolition started this tick. Construction only lands
  // at tick end, so a second cancel or death in the same tick would
  // otherwise miss demolition status. Cleared in capture_fog after cleanup.
  pendingDemolish: Set<number>;
  // Sites cancelled this tick (despawn lands at tick end). Cleared with
  // pendingDemolish so same-tick Cancel -> Place under gray fog sees the freed cells.
  pendingDespawn: Set<number>;
  // Serialized road projects keyed by a monotonically increasing id
  // (referenced by RoadSegment.project); the counter is serialized with
  // the state and finished projects are deleted so it never grows.
  projects: Map<number, RoadProject>;
  nextProjectId: number;
  segmentParts: readonly RoadSegmentPartsFn[];
  ruinParts: readonly RuinPartsFn[];
}

export function placementRule(kind: ResolvedStructure): PlacementRule {
  return {
    w: kind.footprint.w,
    h: kind.footprint.h,
    node: kind.node !== undefined,
    connect: kind.node?.connect ?? 0,
    requiresDeposit: kind.requiresDeposit ?? -1,
  };
}

export function ownStructureAt(
  env: ConstructionEnv,
  ctx: SystemContext,
  faction: FactionId,
  x: number,
  y: number,
  excludeDemolishing: boolean,
): boolean {
  const st = ctx.read(Structure);
  const fac = ctx.read(Faction);
  const cons = ctx.read(Construction);
  for (const id of ctx.query([Structure, Faction, InWorld])) {
    if ((fac.id[id] ?? 0) !== faction || env.pendingDespawn.has(id)) {
      continue;
    }
    if (
      excludeDemolishing &&
      ((ctx.has(Construction, id as EntityId) && (cons.mode[id] ?? 0) === MODE_DEMOLISH) ||
        env.pendingDemolish.has(id))
    ) {
      continue;
    }
    const kind = env.db.structures.byIndex(st.kind[id] ?? 0);
    if (kind === undefined) {
      continue;
    }
    const sx = st.x[id] ?? 0;
    const sy = st.y[id] ?? 0;
    if (x >= sx && x < sx + kind.footprint.w && y >= sy && y < sy + kind.footprint.h) {
      return true;
    }
  }
  return false;
}

function ownDemolishingAt(
  env: ConstructionEnv,
  ctx: SystemContext,
  faction: FactionId,
  x: number,
  y: number,
): boolean {
  const st = ctx.read(Structure);
  const fac = ctx.read(Faction);
  const cons = ctx.read(Construction);
  for (const id of ctx.query([Structure, Faction, InWorld])) {
    if ((fac.id[id] ?? 0) !== faction || env.pendingDespawn.has(id)) {
      continue;
    }
    const isDemolish =
      (ctx.has(Construction, id as EntityId) && (cons.mode[id] ?? 0) === MODE_DEMOLISH) ||
      env.pendingDemolish.has(id);
    if (!isDemolish) {
      continue;
    }
    const kind = env.db.structures.byIndex(st.kind[id] ?? 0);
    if (kind === undefined) {
      continue;
    }
    const sx = st.x[id] ?? 0;
    const sy = st.y[id] ?? 0;
    if (x >= sx && x < sx + kind.footprint.w && y >= sy && y < sy + kind.footprint.h) {
      return true;
    }
  }
  return false;
}

// The authoritative placement view: terrain + logistics queries +
// this faction's reservation map. `exceptId` ignores one blueprint's
// own reservation (used when checking whether it can start).
export function placementView(
  env: ConstructionEnv,
  ctx: SystemContext,
  faction: FactionId,
  exceptId = -1,
  allowOwnDemolishing = false,
): PlacementView {
  const terrain = env.terrain;
  const reserved = env.reservations.get(faction);
  const exploredQuery = env.explored;
  const visibleQuery = env.visible;
  return {
    width: terrain.width,
    height: terrain.height,
    passable: (x, y) => terrain.staticPassable(x, y, env.groundCls),
    heightAt: (x, y) => terrain.heightAt(x, y),
    isRamp: (x, y) => terrain.isRamp(x, y),
    blocked: (x, y) => {
      // Unseen cells must never read raw global terrain.blocked() — direct and
      // blueprint placement both match observer-known occupancy (own + VisionMemory).
      if (visibleQuery !== undefined && !visibleQuery(ctx, faction, x, y)) {
        return (
          ownStructureAt(env, ctx, faction, x, y, allowOwnDemolishing) ||
          (env.rememberedOccupied?.(ctx, faction, x, y) ?? false)
        );
      }
      if (!terrain.blocked(x, y)) {
        return false;
      }
      if (allowOwnDemolishing && ownDemolishingAt(env, ctx, faction, x, y)) {
        return false;
      }
      return true;
    },
    reservedByOwn: (x, y) => {
      const v = reserved?.get(y * terrain.width + x) ?? 0;
      return v !== 0 && v !== exceptId + 1;
    },
    covered: (x, y) => env.logistics.covered(ctx, faction, x, y),
    depositAt: (x, y) => terrain.depositAt(x, y),
    connects: (rule, x, y) =>
      env.logistics.connectsToNetwork(ctx, faction, { x, y, w: rule.w, h: rule.h }, rule.connect),
    excluded: (x, y) => hostileExclusionHit(env, ctx, faction, x, y),
    ...(exploredQuery !== undefined
      ? { explored: (x: number, y: number) => exploredQuery(ctx, faction, x, y) }
      : {}),
    ...(visibleQuery !== undefined
      ? { visible: (x: number, y: number) => visibleQuery(ctx, faction, x, y) }
      : {}),
  };
}

// Is the cell inside a hostile operational structure's exclusion
// radius? Non-node distance check at the placed footprint centre;
// friendly structures and ruins (no Faction) never exclude.
function hostileExclusionHit(
  env: ConstructionEnv,
  ctx: SystemContext,
  faction: FactionId,
  x: number,
  y: number,
): boolean {
  const st = ctx.read(Structure);
  const fac = ctx.read(Faction);
  for (const id of ctx.query([Structure, Faction, InWorld])) {
    if (ctx.has(UnderConstruction, id as EntityId)) {
      continue;
    }
    const other = fac.id[id] ?? 0;
    if (!ctx.isHostile(faction, other as FactionId)) {
      continue;
    }
    const kind = env.db.structures.byIndex(st.kind[id] ?? 0);
    const r = kind?.exclusion;
    if (kind === undefined || r === undefined) {
      continue;
    }
    const cx = (st.x[id] ?? 0) + kind.footprint.w / 2;
    const cy = (st.y[id] ?? 0) + kind.footprint.h / 2;
    const dx = x + 0.5 - cx;
    const dy = y + 0.5 - cy;
    if (dx * dx + dy * dy <= r * r) {
      return true;
    }
  }
  return false;
}

export function footprintCells(
  kind: ResolvedStructure,
  x: number,
  y: number,
  visit: (cell: number, cx: number, cy: number) => void,
  width: number,
): void {
  for (let dy = 0; dy < kind.footprint.h; dy++) {
    for (let dx = 0; dx < kind.footprint.w; dx++) {
      visit((y + dy) * width + x + dx, x + dx, y + dy);
    }
  }
}

export function setFootprintBlocked(
  env: ConstructionEnv,
  kind: ResolvedStructure,
  x: number,
  y: number,
  blocked: boolean,
): void {
  const cells: { x: number; y: number }[] = [];
  footprintCells(kind, x, y, (_cell, cx, cy) => cells.push({ x: cx, y: cy }), env.terrain.width);
  env.terrain.setBlocked(cells, blocked);
}

export function freeReservation(
  env: ConstructionEnv,
  faction: FactionId,
  kind: ResolvedStructure,
  x: number,
  y: number,
  blueprintId: number,
): void {
  const map = env.reservations.get(faction);
  if (map === undefined) {
    return;
  }
  footprintCells(
    kind,
    x,
    y,
    (cell) => {
      if (map.get(cell) === blueprintId + 1) {
        map.delete(cell);
      }
    },
    env.terrain.width,
  );
}

// ---- serialized reservation state ------------------------------------

export function saveReservations(env: ConstructionEnv): Serializable {
  const out: Record<string, Record<string, number>> = {};
  for (const [faction, map] of [...env.reservations.entries()].sort((a, b) => a[0] - b[0])) {
    const cells: Record<string, number> = {};
    for (const [cell, id] of [...map.entries()].sort((a, b) => a[0] - b[0])) {
      cells[String(cell)] = id;
    }
    out[String(faction)] = cells;
  }
  return out;
}

export function loadReservations(env: ConstructionEnv, data: Serializable): void {
  env.reservations.clear();
  const record = data as unknown as Record<string, Record<string, number>>;
  for (const [faction, cells] of Object.entries(record)) {
    const map = new Map<number, number>();
    for (const [cell, id] of Object.entries(cells)) {
      map.set(Number(cell), id);
    }
    env.reservations.set(Number(faction), map);
  }
}
