// Construction-owned components (ADR 0012): placed structures, in-flight
// build/demolish progress, reserved blueprints and salvage drops.
import { defineComponent } from '../../../kernel/index';

// A placed structure (site or building); x,y is the footprint top-left,
// and paidCostBp locks demolition salvage to the BuildCost bp paid at spawn.
export const Structure = defineComponent('frontline_td:structure', {
  kind: 'u16',
  x: 'u16',
  y: 'u16',
  paidCostBp: 'u32',
});

export const MODE_BUILD = 0;
export const MODE_DEMOLISH = 1;

// Build/demolish progress in milli-work (1000 per baseline tick).
// `startHpBp` remembers the site's initial HP fraction so HealIntent scales cleanly to 100%.
export const Construction = defineComponent('frontline_td:construction_progress', {
  progress: 'u32',
  total: 'u32',
  mode: 'u8',
  startHpBp: 'u16',
});

export const ORIGIN_MANUAL = 0;
export const ORIGIN_REBUILD = 1;

// A reserved blueprint: Faction + Blueprint only (no InWorld/Position),
// invisible to other factions and to every system but construction.
export const Blueprint = defineComponent('frontline_td:blueprint', {
  kind: 'u16',
  x: 'u16',
  y: 'u16',
  activated: 'u8',
  orderTick: 'u32',
  origin: 'u8',
  waitingReason: 'u8',
});

// Refund pile shipped home through logistics export slots.
export const Salvage = defineComponent('frontline_td:salvage', {});

// Core tag: construction-owned flag present only on operational
// structures whose content sets `core` (added at spawn-complete or on
// site completion). Batch B's victory module reads it.
export const Core = defineComponent('frontline_td:core', {});

// Ruin tag (M5): a destroyed capture structure left in place — no
// Faction, footprint stays blocked until capture turns it into a fresh
// site. Ruin-only extras (capture progress) arrive via ruinParts.
export const Ruin = defineComponent('frontline_td:ruin', {});

// A live road-build segment; `project` indexes the construction module's
// serialized road-project list.
export const RoadSegment = defineComponent('frontline_td:road_segment', {
  project: 'u32',
});
