// Production protocol: inspector contract for structure producers.
import { defineStat } from '../../core/index';

// Structure production speed in milli-work per tick (1000 = 1.0x; linear response, floor-quantized, min 0, max 2e9).
export const ProductionSpeed = defineStat('frontline_td:production.speed', {
  curve: { kind: 'linear' },
  min: 0,
  max: 2_000_000_000,
  quantize: 'floor',
  displayUnit: 'milli',
});

// Inspector section id for production entities.
export const PRODUCTION_INSPECTOR_ID = 'frontline_td:production';

// Possible producer operational states.
export const PRODUCTION_STATES = [
  'producing',
  'waiting_inputs',
  'output_full',
  'ready',
  'locked',
] as const;

// String state name union derived from PRODUCTION_STATES.
export type ProductionStateName = (typeof PRODUCTION_STATES)[number];

// Inspector section payload emitted by frontline_td:production.
export type ProductionInspection = {
  state: ProductionStateName;
  progress: number;
  total: number;
  missing: number[];
  full: number[];
  nextUnit?: string;
};
