// Snapshot-backed PlacementView adapter (M3 D; moved to rules/ in M4 so
// eval bots share it): the build ghost previews
// the shared placement rules against the latest snapshot — terrain
// height/surface/blocked layers, the observer's service-coverage layer,
// and own blueprints from the structures channel. `connects` approximates
// the sim's path-cost check with straight-line edge distance, so the
// preview may pass where the sim later rejects; the rejection toast then
// explains the real reason.
import { isContentUnlocked, readChannel, readLayer } from '../../../core/index';
import type { Snapshot } from '../../../core/index';
import type { ContentDb, ResolvedMap, ResolvedStructure } from '../../../content/index';
import type { FootprintCode, PlacementRule, PlacementView, RangeCode } from './placement';
import { checkFootprint, checkRange } from './placement';
import {
  StructuresChannel,
  STATE_BLUEPRINT,
  STATE_DEMOLISHING,
  STATE_OPERATIONAL,
  STATE_WAITING,
} from '../protocol';
import { SERVICE_LAYER_ID } from '../../logistics/protocol';
import {
  TERRAIN_BLOCKED_LAYER_ID,
  TERRAIN_HEIGHT_LAYER_ID,
  TERRAIN_SURFACE_LAYER_ID,
} from '../../terrain/protocol';
import { DenseUnitsChannel } from '../../units/protocol';
import { VISION_STATE_LAYER_ID, VisionMemoryChannel } from '../../vision/protocol';

// Conservative edge-to-edge estimate between two footprints: centre
// distance minus each footprint's half extent along the dominant axis.
function edgeDistance(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): number {
  const dx = Math.max(0, Math.abs(bx - ax) - (aw + bw) / 2);
  const dy = Math.max(0, Math.abs(by - ay) - (ah + bh) / 2);
  return Math.sqrt(dx * dx + dy * dy);
}

export interface PlacementViewOptions {
  // Blueprint placements can reserve over own demolishing structures.
  readonly blueprint?: boolean;
  // Structure or blueprint handles marked for cancel/removal during pause planning.
  readonly freedHandles?: ReadonlySet<number>;
}

export function makePlacementView(
  db: ContentDb,
  map: ResolvedMap,
  snapshot: Snapshot,
  observer: number,
  // Hostility predicate over channel factions; default treats every
  // non-own, non-neutral faction as hostile (correct for the current
  // two-faction matches — clients with relations inject their own).
  isHostile?: (faction: number) => boolean,
  // Optional client-queued footprints (e.g. paused placements awaiting tick).
  extraReservations?: readonly { x: number; y: number; w: number; h: number }[],
  opts?: PlacementViewOptions,
): PlacementView {
  const hostile = isHostile ?? ((f) => f !== 0 && f !== observer);
  const allowOwnDemolishing = opts?.blueprint === true;
  const freedHandles = opts?.freedHandles;
  const { width, height } = map.grid;
  const heights = readLayer(snapshot, TERRAIN_HEIGHT_LAYER_ID) ?? map.grid.heights;
  const surfaces = readLayer(snapshot, TERRAIN_SURFACE_LAYER_ID) ?? map.grid.surfaces;
  const blocked = readLayer(snapshot, TERRAIN_BLOCKED_LAYER_ID) ?? undefined;
  const service = readLayer(snapshot, `${SERVICE_LAYER_ID}#${observer}`) ?? undefined;
  const vision = readLayer(snapshot, `${VISION_STATE_LAYER_ID}#${observer}`) ?? undefined;
  const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? 0;
  const channel = readChannel(snapshot, StructuresChannel) ?? undefined;

  const inBounds = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height;
  const idx = (x: number, y: number): number => y * width + x;
  const cellVisible = (x: number, y: number): boolean =>
    vision === undefined ? true : inBounds(x, y) && (vision[idx(x, y)] ?? 0) === 2;
  const cellExplored = (x: number, y: number): boolean =>
    vision === undefined ? true : inBounds(x, y) && (vision[idx(x, y)] ?? 0) >= 1;

  // Own footprints from the channel: blueprints reserve, completed nodes
  // are `connects` anchors. Visible/remembered non-reservation structures
  // build an observer-safe occupancy overlay when vision fog is active.
  const reservations: { x: number; y: number; w: number; h: number }[] =
    extraReservations !== undefined ? [...extraReservations] : [];
  const knownOccupied: { x: number; y: number; w: number; h: number }[] = [];
  const demolishingOwn: { x: number; y: number; w: number; h: number }[] = [];
  const freedOwn: { x: number; y: number; w: number; h: number }[] = [];
  const nodes: { x: number; y: number; w: number; h: number; connect: number }[] = [];
  const excluders: { cx: number; cy: number; r: number }[] = [];
  if (channel !== undefined) {
    for (let i = 0; i < channel.handles.length; i++) {
      const handle = channel.handles[i] ?? 0;
      const kind = db.structures.byIndex(channel.kind[i] ?? 0);
      if (kind === undefined) {
        continue;
      }
      const x = channel.x[i] ?? 0;
      const y = channel.y[i] ?? 0;
      const w = kind.footprint.w;
      const h = kind.footprint.h;
      const state = channel.state[i] ?? 0;
      const faction = channel.faction[i] ?? 0;
      if (faction === observer) {
        if (state === STATE_BLUEPRINT || state === STATE_WAITING) {
          if (freedHandles === undefined || !freedHandles.has(handle)) {
            reservations.push({ x, y, w, h });
          }
          continue;
        }
        if (freedHandles !== undefined && freedHandles.has(handle)) {
          // Only pre-completion sites vanish immediately on cancel; operational
          // buildings still require demolishTicks, so blueprint placement treats
          // them as demolishingOwn (matching sim env.pendingDemolish).
          if (state !== STATE_OPERATIONAL && state !== STATE_DEMOLISHING) {
            freedOwn.push({ x, y, w, h });
            continue;
          }
          if (state === STATE_OPERATIONAL && allowOwnDemolishing) {
            demolishingOwn.push({ x, y, w, h });
            continue;
          }
        }
        if (state === STATE_DEMOLISHING && allowOwnDemolishing) {
          demolishingOwn.push({ x, y, w, h });
          continue;
        }
        knownOccupied.push({ x, y, w, h });
        if (state === STATE_OPERATIONAL && kind.node !== undefined) {
          nodes.push({ x, y, w, h, connect: kind.node.connect });
        }
      } else {
        knownOccupied.push({ x, y, w, h });
        if (state === STATE_OPERATIONAL && kind.exclusion !== undefined && hostile(faction)) {
          excluders.push({
            cx: x + w / 2,
            cy: y + h / 2,
            r: kind.exclusion,
          });
        }
      }
    }
  }
  // Remembered non-own structures (vision memory) keep excluding and keep
  // occupying their remembered footprint while out of live sight.
  const memory = readChannel(snapshot, VisionMemoryChannel) ?? undefined;
  if (memory !== undefined) {
    for (let i = 0; i < memory.handles.length; i++) {
      const kind = db.structures.byIndex(memory.kind[i] ?? 0);
      if (kind === undefined) {
        continue;
      }
      const x = memory.x[i] ?? 0;
      const y = memory.y[i] ?? 0;
      knownOccupied.push({ x, y, w: kind.footprint.w, h: kind.footprint.h });
      if (
        (memory.state[i] ?? -1) === STATE_OPERATIONAL &&
        kind.exclusion !== undefined &&
        hostile(memory.faction[i] ?? 0)
      ) {
        excluders.push({
          cx: x + kind.footprint.w / 2,
          cy: y + kind.footprint.h / 2,
          r: kind.exclusion,
        });
      }
    }
  }

  const inRects = (
    rects: readonly { x: number; y: number; w: number; h: number }[],
    x: number,
    y: number,
  ): boolean => rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);

  return {
    width,
    height,
    passable: (x, y) =>
      inBounds(x, y) &&
      (db.surfaces.byIndex(surfaces[idx(x, y)] ?? 0)?.costs[groundCls] ?? -1) >= 0,
    heightAt: (x, y) => (inBounds(x, y) ? (heights[idx(x, y)] ?? 0) : -1),
    isRamp: (x, y) => inBounds(x, y) && (map.grid.ramps[idx(x, y)] ?? 0) !== 0,
    blocked: (x, y) => {
      if (!inBounds(x, y)) {
        return false;
      }
      if (vision !== undefined) {
        // Fog-safe occupancy: never read unfiltered TERRAIN_BLOCKED_LAYER_ID when
        // a vision layer is active, so unseen enemy structures are not leaked.
        return inRects(knownOccupied, x, y);
      }
      if ((blocked?.[idx(x, y)] ?? 0) === 0) {
        return false;
      }
      return !inRects(demolishingOwn, x, y) && !inRects(freedOwn, x, y);
    },
    reservedByOwn: (x, y) => inRects(reservations, x, y),
    covered: (x, y) => inBounds(x, y) && (service?.[idx(x, y)] ?? 0) !== 0,
    depositAt: (x, y) =>
      inBounds(x, y) ? (db.surfaces.byIndex(surfaces[idx(x, y)] ?? 0)?.deposit ?? -1) : -1,
    connects: (rule, x, y) =>
      nodes.some(
        (n) =>
          edgeDistance(
            x + rule.w / 2,
            y + rule.h / 2,
            rule.w,
            rule.h,
            n.x + n.w / 2,
            n.y + n.h / 2,
            n.w,
            n.h,
          ) *
            10 <=
          Math.min(rule.connect, n.connect),
      ),
    // Same metric as the sim: footprint-centre cell centre vs the
    // excluder's structure centre, squared radius.
    excluded: (x, y) =>
      excluders.some((e) => {
        const dx = x + 0.5 - e.cx;
        const dy = y + 0.5 - e.cy;
        return dx * dx + dy * dy <= e.r * e.r;
      }),
    explored: cellExplored,
    visible: cellVisible,
  };
}

export function hasUnitsInFootprint(
  snapshot: Snapshot | null,
  x: number,
  y: number,
  w: number,
  h: number,
): boolean {
  if (snapshot === null) {
    return false;
  }
  const units = readChannel(snapshot, DenseUnitsChannel);
  if (units === null) {
    return false;
  }
  const x1 = x + w;
  const y1 = y + h;
  for (let i = 0; i < units.handles.length; i++) {
    const px = units.x[i] ?? 0;
    const py = units.y[i] ?? 0;
    if (px >= x && px < x1 && py >= y && py < y1) {
      return true;
    }
  }
  return false;
}

export function evaluateFootprintCells(
  rule: PlacementRule,
  x: number,
  y: number,
  view: PlacementView,
  snapshot: Snapshot | null,
  opts: { blueprint: boolean; unlocked: boolean; rangeOk: boolean },
  out: Uint8Array,
): number {
  const count = Math.min(out.length, Math.max(0, rule.w) * Math.max(0, rule.h));
  if (count === 0) {
    return 0;
  }
  if (!opts.unlocked || (!opts.blueprint && !opts.rangeOk)) {
    out.fill(0, 0, count);
    return count;
  }
  if (rule.requiresDeposit >= 0) {
    let allExplored = true;
    let depositFound = false;
    for (let dy = 0; dy < rule.h; dy++) {
      for (let dx = 0; dx < rule.w; dx++) {
        const cx = x + dx;
        const cy = y + dy;
        if (view.explored?.(cx, cy) === false) {
          allExplored = false;
          break;
        }
        if (view.depositAt(cx, cy) === rule.requiresDeposit) {
          depositFound = true;
        }
      }
      if (!allExplored) {
        break;
      }
    }
    if (!allExplored || !depositFound) {
      out.fill(0, 0, count);
      return count;
    }
  }
  let anchorH = -1;
  for (let dy = 0; dy < rule.h && anchorH < 0; dy++) {
    for (let dx = 0; dx < rule.w; dx++) {
      const cx = x + dx;
      const cy = y + dy;
      if (
        cx >= 0 &&
        cy >= 0 &&
        cx < view.width &&
        cy < view.height &&
        view.explored?.(cx, cy) !== false
      ) {
        anchorH = view.heightAt(cx, cy);
        break;
      }
    }
  }
  const units =
    !opts.blueprint && snapshot !== null ? readChannel(snapshot, DenseUnitsChannel) : null;
  let idx = 0;
  for (let dy = 0; dy < rule.h; dy++) {
    for (let dx = 0; dx < rule.w; dx++) {
      if (idx >= count) {
        return count;
      }
      const cx = x + dx;
      const cy = y + dy;
      let cellCode =
        cx >= 0 &&
        cy >= 0 &&
        cx < view.width &&
        cy < view.height &&
        view.explored?.(cx, cy) !== false &&
        view.passable(cx, cy) &&
        !view.isRamp(cx, cy) &&
        view.heightAt(cx, cy) === anchorH &&
        !view.blocked(cx, cy) &&
        !view.reservedByOwn(cx, cy)
          ? 1
          : 0;
      if (cellCode === 1 && units !== null) {
        for (let i = 0; i < units.handles.length; i++) {
          const px = units.x[i] ?? 0;
          const py = units.y[i] ?? 0;
          if (px >= cx && px < cx + 1 && py >= cy && py < cy + 1) {
            // 2 marks transient mover overlap (auto-queues to STATE_WAITING on click).
            cellCode = 2;
            break;
          }
        }
      }
      out[idx++] = cellCode;
    }
  }
  return count;
}

interface EvaluatePlacementParams {
  readonly db: ContentDb;
  readonly map: ResolvedMap;
  readonly snapshot: Snapshot;
  readonly observer: number;
  readonly kind: ResolvedStructure;
  readonly x: number;
  readonly y: number;
  readonly blueprint: boolean;
  readonly isHostile?: (faction: number) => boolean;
  readonly extraReservations?: readonly { x: number; y: number; w: number; h: number }[];
  readonly freedHandles?: ReadonlySet<number>;
}

interface PlacementEvaluation {
  readonly rule: PlacementRule;
  readonly view: PlacementView;
  readonly unlocked: boolean;
  readonly footprintCode: FootprintCode;
  readonly rangeCode: RangeCode;
  readonly unitsBlocking: boolean;
  readonly rangeOk: boolean;
  readonly code: FootprintCode | RangeCode | 'locked' | 'units_in_way';
}

export function evaluatePlacement({
  db,
  map,
  snapshot,
  observer,
  kind,
  x,
  y,
  blueprint,
  isHostile,
  extraReservations,
  freedHandles,
}: EvaluatePlacementParams): PlacementEvaluation {
  const view = makePlacementView(db, map, snapshot, observer, isHostile, extraReservations, {
    blueprint,
    ...(freedHandles !== undefined ? { freedHandles } : {}),
  });
  const rule: PlacementRule = {
    w: kind.footprint.w,
    h: kind.footprint.h,
    node: kind.node !== undefined,
    connect: kind.node?.connect ?? 0,
    requiresDeposit: kind.requiresDeposit ?? -1,
  };
  const unlocked = isContentUnlocked(snapshot, kind.requiresUnlock);
  const footprintCode = checkFootprint(rule, x, y, view);
  const rangeCode = checkRange(rule, x, y, view);
  const rangeOk = blueprint || rangeCode === 'ok';
  const unitsBlocking =
    !blueprint &&
    unlocked &&
    footprintCode === 'ok' &&
    rangeOk &&
    hasUnitsInFootprint(snapshot, x, y, kind.footprint.w, kind.footprint.h);
  let code: PlacementEvaluation['code'];
  if (!unlocked) {
    code = 'locked';
  } else if (footprintCode !== 'ok') {
    code = footprintCode;
  } else if (!rangeOk) {
    code = rangeCode;
  } else if (unitsBlocking) {
    code = 'units_in_way';
  } else {
    code = 'ok';
  }
  return {
    rule,
    view,
    unlocked,
    footprintCode,
    rangeCode,
    unitsBlocking,
    rangeOk,
    code,
  };
}
