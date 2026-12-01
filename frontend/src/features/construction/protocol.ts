// Construction protocol (ADR 0012, ADR 0023, ADR 0067): build stats,
// place/activate/cancel commands, completion event, per-observer
// structures/salvage/roadworks snapshot channels, and state/reason codes.
import { defineCommand, defineEvent, defineSnapshotChannel, defineStat, s } from '../../core/index';

// Build and demolish work rate in milli-work per tick (linear response, floor-quantized, min 0, max 2e9).
export const BuildSpeed = defineStat('frontline_td:construction.build_speed', {
  curve: { kind: 'linear' },
  min: 0,
  max: 2_000_000_000,
  quantize: 'floor',
  displayUnit: 'milli',
});

// Site material cost scale in basis points (hyperbolic curve, floor-quantized, [0, 1_000_000]).
export const BuildCost = defineStat('frontline_td:construction.build_cost', {
  curve: { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 },
  min: 0,
  max: 1_000_000,
  quantize: 'floor',
  lowerIsBetter: true,
  displayUnit: 'bp',
});

// Demolition salvage refund multiplier in milli cargo (sigmoid curve, floor-quantized, min 0, max 2e9).
export const SalvageRate = defineStat('frontline_td:construction.salvage_rate', {
  curve: { kind: 'sigmoid', maxGainBp: 10000, slopeBp: 10000 },
  min: 0,
  max: 2_000_000_000,
  quantize: 'floor',
  displayUnit: 'milli',
});

// Subject tags assigned to road-segment build entities and matched by RoadPanel previews.
export const ROAD_SEGMENT_TAGS = ['frontline_td:kind.road_segment'] as const;

// construction.place: kind is a structure content id; blueprint spawns a
// reservation instead of a site (activate=true enters STATE_WAITING).
export const PlaceCommand = defineCommand(
  'frontline_td:construction.place',
  s.object({
    kind: s.contentId(),
    x: s.int({ min: 0 }),
    y: s.int({ min: 0 }),
    blueprint: s.bool(),
    activate: s.optional(s.bool()),
  }),
);

// construction.activate: activate blueprint handles for auto-start.
export const ActivateCommand = defineCommand(
  'frontline_td:construction.activate',
  s.object({
    blueprints: s.array(s.int({ min: 0 }), { maxLength: 256 }),
  }),
);

// construction.deactivate: return activated waiting blueprints to dormant reservation.
export const DeactivateCommand = defineCommand(
  'frontline_td:construction.deactivate',
  s.object({
    blueprints: s.array(s.int({ min: 0 }), { maxLength: 256 }),
  }),
);

// construction.cancel: blueprint -> despawn; build site -> salvage of
// delivered materials; finished building -> demolition.
export const CancelCommand = defineCommand(
  'frontline_td:construction.cancel',
  s.object({
    targets: s.array(s.int({ min: 0 }), { maxLength: 256 }),
  }),
);

// construction.upgrade_links: order road projects on links between own
// nodes (a/b are node entity handles); level is a roadLevels index.
export const UpgradeLinksCommand = defineCommand(
  'frontline_td:construction.upgrade_links',
  s.object({
    links: s.array(s.object({ a: s.int({ min: 0 }), b: s.int({ min: 0 }) }), {
      maxLength: 64,
    }),
    level: s.int({ min: 0 }),
  }),
);

// Data handed to the injected road-segment parts factories (logistics
// contributes site slots + FixedAttach, combat Health + Targetable).
export interface RoadSegmentDesc {
  // Road level being built (roadLevels index).
  level: number;
  // Cells in this segment.
  cells: number;
  // Build duration in ticks.
  totalTicks: number;
  // Flat segment hit points (units).
  hp: number;
  // Site material demand (cargo index -> milli), already x cells.
  cost: readonly { cargo: number; milli: number }[];
  // Upstream node entity handle (FixedAttach target).
  node: number;
  // Path cost from the upstream node to the segment's far end.
  lastMile: number;
}

// Per-observer road-works snapshot: live segments plus planned projects.
export interface RoadWorks {
  segments: {
    handles: Float64Array;
    x: Float32Array;
    y: Float32Array;
    progressBp: Uint16Array;
    hpBp: Uint16Array;
  };
  projects: {
    // Project i's cells occupy cells[offsets[i]..offsets[i+1]].
    offsets: Uint32Array;
    cells: Uint32Array;
    // Cells already paved by this project.
    built: Uint16Array;
    level: Uint8Array;
  };
}
// Snapshot channel carrying live road-build segments and planned road projects per observer.
export const RoadWorksChannel = defineSnapshotChannel<RoadWorks>(
  'frontline_td:construction.roadworks',
);

// Payload emitted when a construction site completes and becomes operational.
export type ConstructionCompletedPayload = {
  handle: number;
  // Structure content index.
  kind: number;
  // Owning faction; required for 'issuer' visibility filtering.
  issuer: number;
};

// Event emitted when a construction site completes (visible to the owning issuer).
export const ConstructionCompleted = defineEvent<ConstructionCompletedPayload>(
  'frontline_td:construction.completed',
  'issuer',
);

// Structures channel row state: unactivated blueprint reservation.
export const STATE_BLUEPRINT = 0;
// Structures channel row state: activated blueprint waiting on placement blockers.
export const STATE_WAITING = 1;
// Structures channel row state: active construction site under construction.
export const STATE_SITE = 2;
// Structures channel row state: completed operational structure.
export const STATE_OPERATIONAL = 3;
// Structures channel row state: structure currently being demolished.
export const STATE_DEMOLISHING = 4;
// Structures channel row state: destroyed capture structure ruin awaiting capture.
export const STATE_RUIN = 5;
// Ordered display state names indexed by StructuresChannel state code.
export const STATE_NAMES = [
  'blueprint',
  'waiting',
  'site',
  'operational',
  'demolishing',
  'ruin',
] as const;

// Waiting-reason codes packed into StructuresChannel.waitingReason.
export const WAITING_NONE = 0;
export const WAITING_NO_VISION = 1;
export const WAITING_UNITS_IN_WAY = 5;
export const WAITING_LOCKED = 7;

const WAITING_REASON_NAMES = [
  '',
  'no_vision',
  'not_covered',
  'not_connected',
  'hostile_zone',
  'units_in_way',
  'occupied',
  'locked',
  'terrain',
  'reserved',
  'unexplored',
] as const;

export const STRUCT_FLAG_REBUILD = 1;

export function waitingReasonCode(reason: string | null | undefined): number {
  if (reason === null || reason === undefined || reason === '') {
    return WAITING_NONE;
  }
  const idx = (WAITING_REASON_NAMES as readonly string[]).indexOf(reason);
  return idx > 0 ? idx : WAITING_NONE;
}

export function waitingReasonName(code: number): string | null {
  const name = WAITING_REASON_NAMES[code];
  return name !== undefined && name !== '' ? name : null;
}

// Per-observer structures snapshot table covering blueprints, sites, operational structures, and ruins.
export interface ConstructionStructures {
  handles: Float64Array;
  // Structure content index.
  kind: Uint16Array;
  // Footprint top-left cell.
  x: Uint16Array;
  y: Uint16Array;
  faction: Uint16Array;
  state: Uint8Array;
  progressBp: Uint16Array;
  // 10000 until combat (batch C) adds health.
  hpBp: Uint16Array;
  // BuildCost bp paid at spawn (0 for ruins and free rebuilds).
  paidCostBp: Uint32Array;
  // Waiting blocker code for STATE_WAITING rows (WAITING_NONE otherwise).
  waitingReason?: Uint8Array;
  // Per-row bitflags (STRUCT_FLAG_REBUILD for combat-destruction rebuild blueprints).
  flags?: Uint8Array;
}

// Snapshot channel carrying visible structures and own blueprints per observer.
export const StructuresChannel = defineSnapshotChannel<ConstructionStructures>(
  'frontline_td:construction.structures',
);

// Per-observer salvage piles table carrying world positions.
export interface ConstructionSalvage {
  handles: Float64Array;
  x: Float32Array;
  y: Float32Array;
}

// Snapshot channel carrying owner-visible salvage refund piles.
export const SalvageChannel = defineSnapshotChannel<ConstructionSalvage>(
  'frontline_td:construction.salvage',
);

// Inspector section id for construction entities.
export const CONSTRUCTION_INSPECTOR_ID = 'frontline_td:construction';

// String state names corresponding to StructuresChannel row states.
export type ConstructionStateName = (typeof STATE_NAMES)[number];

// Converts a numeric StructuresChannel state code into its string state name.
export function structureStateName(code: number): ConstructionStateName {
  return STATE_NAMES[code] ?? 'operational';
}

// Delivered vs required cargo amounts for a single construction site slot.
export type ConstructionSiteSlot = {
  cargo: number;
  required: number;
  delivered: number;
};

// Inspector section payload emitted by frontline_td:construction.
export type ConstructionInspection = {
  state: ConstructionStateName;
  kind: string;
  x: number;
  y: number;
  progress: number;
  total: number;
  progressBp: number;
  waiting?: string | null;
  slots?: ConstructionSiteSlot[];
};
