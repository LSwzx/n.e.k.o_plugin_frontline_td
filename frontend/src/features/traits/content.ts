// Traits content schema (ADR 0071): a trait is one deal — what the faction
// gains right now, and how much harder the coming waves get. `grant` is
// written in content units and converted to milli by the loader (ADR 0020);
// `difficulty` is the only quantity the reward formula reads.
import { s } from '../../core/index';

export const traitSchema = s.object({
  id: s.contentId(),
  // Material granted the moment the trait is taken, in units.
  grant: s.number({ min: 0, max: 2000 }),
  // Difficulty points this deal adds; feeds the net-difficulty reward.
  difficulty: s.int({ min: 0, max: 12 }),
  // Extra units added to the assault wave cap (0 = no effect).
  waveCapDelta: s.optional(s.int({ min: 0, max: 12 })),
  // Breather-length multiplier in bp (10000 = unchanged, 8000 = 20% shorter).
  breatherBp: s.optional(s.int({ min: 2000, max: 10000 })),
});
