// Vision wire surface (M5 batch B): the per-faction fog layer id and
// the observer-scoped memory channel. The layer itself ships inside the
// snapshot's layers map as 'frontline_td:vision.state#<faction>'; the
// channel lists remembered structures whose footprint is NOT currently
// visible (columns mirror the structures channel).
import { defineSnapshotChannel, defineStat } from '../../core/index';

// Effective sight radius in cells (logarithmic scaling around 10000 bp, floor-quantized, min 1, max 256).
export const VisionRange = defineStat('frontline_td:vision.range', {
  curve: { kind: 'log', scaleBp: 5000, pivotBp: 10000 },
  min: 1,
  max: 256,
  quantize: 'floor',
  displayUnit: 'raw',
});

// Per-faction fog grid layer id.
export const VISION_STATE_LAYER_ID = 'frontline_td:vision.state';

// Remembered non-own structure snapshot columns.
export interface VisionMemory {
  handles: Float64Array;
  // Structure content index (as in the structures channel).
  kind: Uint16Array;
  // Footprint top-left in cells.
  x: Uint16Array;
  y: Uint16Array;
  // Last recorded owner faction; 0 for ruins.
  faction: Uint16Array;
  // Last recorded structures-channel state value.
  state: Uint8Array;
}
// Snapshot channel listing remembered structures whose footprint is not currently visible.
export const VisionMemoryChannel = defineSnapshotChannel<VisionMemory>(
  'frontline_td:vision.memory',
);
