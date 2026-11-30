// Logistics components (ADR 0025). CargoStore is a fixed four-slot store
// (0xFFFF cargo = empty); amounts and rates are milli; rates are milli per
// allocation cycle.
import { defineComponent, defineModifier } from '../../../kernel/index';
import { FireRate } from '../../combat/protocol';
import { MoveSpeed } from '../../movement/sim/index';

export const CARGO_SLOTS = 4;
export const EMPTY_CARGO = 0xffff;

export const CargoStore = defineComponent('frontline_td:logistics.cargo_store', {
  cargo0: 'u16',
  baseCap0: 'i32',
  cap0: 'i32',
  amt0: 'i32',
  cls0: 'u8',
  flags0: 'u8',
  since0: 'u32',
  rate0: 'i32',
  unmet0: 'u8',
  cargo1: 'u16',
  baseCap1: 'i32',
  cap1: 'i32',
  amt1: 'i32',
  cls1: 'u8',
  flags1: 'u8',
  since1: 'u32',
  rate1: 'i32',
  unmet1: 'u8',
  cargo2: 'u16',
  baseCap2: 'i32',
  cap2: 'i32',
  amt2: 'i32',
  cls2: 'u8',
  flags2: 'u8',
  since2: 'u32',
  rate2: 'i32',
  unmet2: 'u8',
  cargo3: 'u16',
  baseCap3: 'i32',
  cap3: 'i32',
  amt3: 'i32',
  cls3: 'u8',
  flags3: 'u8',
  since3: 'u32',
  rate3: 'i32',
  unmet3: 'u8',
  // Entity handle of the paying node that ran out of budget last cycle
  // (0 = none).
  bottleneck: 'f64',
  // Last synced (modifierEpoch + 1); 0 means unsynced (spawned/restored/entity-mod).
  syncedEpoch: 'u32',
});

// connect: max link path cost in cost units (cell = 10); service: coverage
// radius in cells; w/h: structure footprint (B1 uses it for link rings).
export const LogisticsNode = defineComponent('frontline_td:logistics.node', {
  connect: 'i32',
  service: 'f64',
  vehicles: 'u16',
  warehouse: 'u8',
  w: 'u8',
  h: 'u8',
});

// Marks an under-construction structure; kind is the structure content
// index, converted tracks whether operational slots were already installed
// in onAfterStructural before SiteStore is removed in logistics.resolve.
export const SiteStore = defineComponent('frontline_td:logistics.site', {
  kind: 'u16',
  converted: 'u8',
});

// Fixed attachment for entities that bind to one specific node (road
// segments): node entity id + generation at spawn time and the last-mile
// cost to the attach point. attachOf prefers this over coverage.
export const FixedAttach = defineComponent('frontline_td:logistics.fixed_attach', {
  node: 'u32',
  gen: 'u32',
  lastMile: 'i32',
});

// Interception strength (bp) this entity applies to hostile link quotas
// inside the corridor around link polylines. Injected via unitParts.
export const Interceptor = defineComponent('frontline_td:logistics.interceptor', {
  strengthBp: 'i32',
});

// Supply-state modifiers (Stage 3 mult_bp so -10000 blackout cannot be
// diluted by additive rate_bp buffs; ADR 0067). Values come from the
// pack logistics config (lowSpeedBp / emptySpeedBp) for MoveSpeed, while
// empty non-export lifeline energy cuts weapon FireRate by -10000 bp.
export const EnergyLowModifier = defineModifier(
  'frontline_td:logistics.energy_low',
  MoveSpeed,
  'mult_bp',
);
export const EnergyEmptyModifier = defineModifier(
  'frontline_td:logistics.energy_empty',
  MoveSpeed,
  'mult_bp',
);
export const PowerOutModifier = defineModifier(
  'frontline_td:logistics.power_out',
  FireRate,
  'mult_bp',
);
