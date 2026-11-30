// Base-pack logistics parameters (ADR 0025 / ADR 0066). Cycle is 1 s of
// sim time; vehicles carry 5 units per trip at 5 cells/s; the low-energy
// band slows movers to 25% and empty leaves 10% emergency crawl speed
// (−9000 bp) while weapon FireRate drops to 0 (−10000 bp).
// hpBands are checked top-down: first band whose aboveBp exceeds the
// entity's health applies, so entries go from lowest threshold up.
import type { LogisticsConfigContent } from '../../features/logistics/content';

export const logisticsConfig: LogisticsConfigContent = {
  cycleSeconds: 1,
  vehicle: { load: 5, speed: 5 },
  lowThresholdBp: 3000,
  lowSpeedBp: -7500,
  // Empty battery is a hard stop: at mult_bp -10000 the stage-3 product is
  // zero, so no add / rate_bp / mult_bp bonus can revive a blackout unit.
  // Consequence: a unit that runs dry outside coverage can never move again,
  // which removes the old "crawl home at 10%" recovery loop.
  emptySpeedBp: -10000,
  hpBandsBp: [
    { aboveBp: 2000, factorBp: 2500 },
    { aboveBp: 5000, factorBp: 5000 },
  ],
  roadLevels: [
    { multiplierBp: 10000 },
    // Paved road: doubles link throughput; 1 material per cell, 0.25 s
    // per cell of build time, 100 hp per 8-cell segment.
    {
      multiplierBp: 20000,
      costPerCell: { 'frontline_td:material': 1 },
      secondsPerCell: 0.25,
      segmentHp: 100,
    },
  ],
  segmentCells: 8,
  corridorWidth: 1.5,
};
