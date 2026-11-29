import { describe, expect, it } from 'vitest';
import {
  TRAIT_BASE_REWARD_UNITS,
  TRAIT_K_BP,
  TRAIT_R_BP,
  netDifficultyBp,
  traitRewardMilli,
} from './index';

describe('trait reward formula', () => {
  it('keeps k inside the design band and r positive', () => {
    // 0.5 < k < 0.85 as signed off in ADR 0066.
    expect(TRAIT_K_BP).toBeGreaterThan(5000);
    expect(TRAIT_K_BP).toBeLessThan(8500);
    expect(TRAIT_R_BP).toBeGreaterThan(0);
  });

  it('nets a fixed fraction of the raw difficulty', () => {
    expect(netDifficultyBp(0)).toBe(0);
    expect(netDifficultyBp(1)).toBe(3000);
    expect(netDifficultyBp(6)).toBe(18_000);
    // Negative points cannot happen, but the helper must not go negative.
    expect(netDifficultyBp(-4)).toBe(0);
  });

  it('pays the base reward only after the net-difficulty term', () => {
    // Declining everything (0 points) must pay nothing.
    expect(traitRewardMilli(0)).toBe(0);
    const base = TRAIT_BASE_REWARD_UNITS * 1000;
    // 3 points -> net 9000 bp -> base × (1 + 0.15 × 0.9) = base × 1.135.
    expect(traitRewardMilli(3)).toBe(Math.floor((base * 1135) / 1000));
  });

  it('is strictly increasing in difficulty points', () => {
    let last = traitRewardMilli(0);
    for (let points = 1; points <= 12; points += 1) {
      const next = traitRewardMilli(points);
      expect(next).toBeGreaterThan(last);
      last = next;
    }
  });
});
