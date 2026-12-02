// Capture profile (M5, ADR 0038 / ADR 0069): structures with `capture`
// become ruins on death instead of freeing their footprint; standing units
// inside `radius` cells of the ruin centre tug the capture progress.
// `seconds` is single-unit capture time; `rebuildSeconds` is rebuild site
// duration; `rebuildStartHpBp` defaults to 5000 (50%); `rebuildCostBp`
// defaults to 0 (pure time-only rebuild).
import { s } from '../../core/index';

export const captureProfileSchema = s.object({
  radius: s.int({ min: 1, max: 64 }),
  seconds: s.number({ min: 0.05, max: 3600 }),
  rebuildSeconds: s.number({ min: 0.05, max: 3600 }),
  rebuildStartHpBp: s.optional(s.int({ min: 1, max: 10000 })),
  rebuildCostBp: s.optional(s.int({ min: 0, max: 10000 })),
});
