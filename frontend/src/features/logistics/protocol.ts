// Logistics protocol (ADR 0025): the intents other features emit, the
// set_priorities command, the per-observer network snapshot channel, and
// the shared cargo-class / unmet-reason codes.
import {
  defineCommand,
  defineIntent,
  defineSnapshotChannel,
  defineStat,
  s,
} from '../../core/index';

export const MAX_CARGO_MILLI = 2_000_000_000;

// Vehicle cargo load per logistics trip in milli (linear response, floor-quantized, [1, 10_000_000]; ADR 0067).
export const LogisticsLoad = defineStat('frontline_td:logistics.vehicle_load', {
  curve: { kind: 'linear' },
  min: 1,
  max: 10_000_000,
  quantize: 'floor',
  displayUnit: 'milli',
});

// Passive per-cycle slot consumption magnitude in milli (hyperbolic response, floor-quantized, [0, MAX_CARGO_MILLI]; ADR 0067).
export const SupplyUpkeep = defineStat('frontline_td:logistics.supply_upkeep', {
  curve: { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 },
  min: 0,
  max: MAX_CARGO_MILLI,
  quantize: 'floor',
  lowerIsBetter: true,
  displayUnit: 'milli',
});

// Cargo store slot capacity in milli (linear response, floor-quantized, [1, MAX_CARGO_MILLI]; ADR 0067).
export const CargoCapacity = defineStat('frontline_td:logistics.cargo_capacity', {
  curve: { kind: 'linear' },
  min: 1,
  max: MAX_CARGO_MILLI,
  quantize: 'floor',
  displayUnit: 'milli',
});

// Cargo slot class codes (CargoStore.cls{i}).
export const CARGO_CONSTRUCTION = 1;
export const CARGO_PRODUCTION = 2;
export const CARGO_RESERVE = 3;
export const CARGO_CLASSES = ['lifeline', 'construction', 'production', 'reserve'] as const;
export type CargoClassName = (typeof CARGO_CLASSES)[number];
export function cargoClassCode(name: CargoClassName): number {
  return CARGO_CLASSES.indexOf(name);
}
// Classes a faction can reorder; lifeline is always first, reserve last.
export const ADJUSTABLE_CLASSES = ['construction', 'production'] as const;

// Unmet-demand reason codes (CargoStore.unmet{i}).
export const UNMET_NONE = 0;
export const UNMET_NOT_COVERED = 1;
export const UNMET_NO_STOCK = 2;
export const UNMET_DISCONNECTED = 3;
export const UNMET_NO_CAPACITY = 4;
export const UNMET_INTERCEPTED = 5;
export const UNMET_REASONS = [
  'none',
  'not_covered',
  'no_stock',
  'disconnected',
  'no_capacity',
  'intercepted',
] as const;

// Per-faction coverage layer id (u8, perFaction).
export const SERVICE_LAYER_ID = 'frontline_td:logistics.service';

// Global road-level layer id (u8): 0 = dirt, >=1 paved level.
export const ROAD_LAYER_ID = 'frontline_td:logistics.road';

// CargoStore slot flag bits.
export const SLOT_EXPORT = 1;
export const SLOT_SITE = 2;
export const SLOT_FROM_RESERVE = 4;
export const SLOT_SPAWN_FILLED = 8;

// Other features only emit these; logistics is the sole reader/resolver.
// cargo is the content-registry index, amount is milli.
export type StoreTransferPayload = {
  handle: number;
  cargo: number;
  amount: number;
};
export const ConsumeIntent = defineIntent<StoreTransferPayload>('frontline_td:logistics.consume');
export const DepositIntent = defineIntent<StoreTransferPayload>('frontline_td:logistics.deposit');

export const SetPrioritiesCommand = defineCommand(
  'frontline_td:logistics.set_priorities',
  s.object({
    order: s.array(s.enumOf(ADJUSTABLE_CLASSES), { maxLength: ADJUSTABLE_CLASSES.length }),
  }),
);

// Stable link identity: the normalized pair of endpoint node handles
// (smaller first). Link indices drift whenever the network channel
// rebuilds, so selections and the upgrade_links payload use these.
export interface RoadLinkKey {
  a: number;
  b: number;
}

export interface LogisticsNetwork {
  // Warehouse stock in milli, by cargo index.
  stock: number[];
  nodes: {
    handles: Float64Array;
    x: Float32Array;
    y: Float32Array;
  };
  links: {
    a: Uint16Array;
    b: Uint16Array;
    outBp: Uint16Array;
    inBp: Uint16Array;
    // 1 when the direction's payer ended the cycle at <= 1% budget and
    // the link carried flow that way this cycle.
    outSat: Uint8Array;
    inSat: Uint8Array;
    // pathCells row ranges: link i occupies pathOffsets[i]..pathOffsets[i+1].
    pathOffsets: Uint32Array;
    // Cell indices (y * width + x) along each link's ground path.
    pathCells: Uint32Array;
    // Effective (road-weighted) multiplier in bp.
    m: Uint32Array;
    // Full-budget quota per direction in milli (interception applied).
    quotaOut: Int32Array;
    quotaIn: Int32Array;
    // Cargo milli actually carried last cycle per direction.
    volOut: Int32Array;
    volIn: Int32Array;
    // Interception reduction in bp (0 = clear corridor).
    intercept: Uint16Array;
  };
  // Demand slots that ended the last cycle unmet, by reason code.
  unmet: number[];
  // Export slots that failed to ship home last cycle, by reason code.
  unmetExport: number[];
  // Full class order names, best-first (lifeline always first).
  priorities: string[];
}

export const LogisticsNetworkChannel = defineSnapshotChannel<LogisticsNetwork>(
  'frontline_td:logistics.network',
);

// Inspector section id for logistics entities.
export const LOGISTICS_INSPECTOR_ID = 'frontline_td:logistics';

// String unmet-demand reason names corresponding to UNMET_* codes.
type UnmetReasonName = (typeof UNMET_REASONS)[number];

// Single CargoStore slot summary inside a logistics inspection.
export type LogisticsSlotInspection = {
  cargo: string | number;
  capacity: number;
  amount: number;
  class: CargoClassName;
  export: boolean;
  site: boolean;
  fromReserve: boolean;
  unmet: UnmetReasonName;
};

// LogisticsNode summary inside a logistics inspection.
type LogisticsNodeInspection = {
  connect: number;
  service: number;
  vehicles: number;
  warehouse: boolean;
};

// Inspector section payload emitted by frontline_td:logistics.
export type LogisticsInspection = {
  slots: LogisticsSlotInspection[];
  bottleneck: number;
  bottleneckAt: { x: number; y: number } | null;
  attachedNode: number | null;
  node: LogisticsNodeInspection | null;
};
