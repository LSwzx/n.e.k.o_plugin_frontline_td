// Trait reward math (ADR 0071), pure and integer-only (ADR 0020):
//
//   net difficulty = points × (1 − k)        k = TRAIT_K_BP / 10000
//   reward         = base × (1 + r × net)    r = TRAIT_R_BP / 10000
//
// Net difficulty stays in basis points so `net × r` never leaves integers.
// Declining every offer means points = 0, hence net = 0 and reward = 0: the
// formula degenerates to "no choice, no pay" instead of a free payout.
import { MILLI, floorDiv } from '../../../core/index';

// 1 − k, in bp: k = 0.7 keeps a third of the nominal difficulty, inside the
// 0.5 < k < 0.85 band the design asks for.
export const TRAIT_K_BP = 7000;
// r: reward bp gained per net-difficulty point.
export const TRAIT_R_BP = 1500;
// Reward for one difficulty point before the k and r scaling, in units.
export const TRAIT_BASE_REWARD_UNITS = 20;

export function netDifficultyBp(points: number): number {
  const safe = points > 0 ? Math.trunc(points) : 0;
  return safe * (10_000 - TRAIT_K_BP);
}

export function traitRewardMilli(points: number): number {
  const net = netDifficultyBp(points);
  if (net === 0) {
    return 0;
  }
  // base × (1 + r × net / 10000) expanded to one integer division.
  return floorDiv(TRAIT_BASE_REWARD_UNITS * MILLI * (100_000_000 + TRAIT_R_BP * net), 100_000_000);
}
