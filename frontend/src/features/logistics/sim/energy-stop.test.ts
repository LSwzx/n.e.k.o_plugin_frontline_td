// Energy blackout is a hard stop (ADR 0067): an empty battery means the unit
// cannot move, and no speed bonus may revive it. Before this pin the empty
// penalty was a x0.1 factor, so a +30% bonus walked a blacked-out robot again.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { evaluateStat } from '../../../core/index';
import { MoveSpeed } from '../../movement/protocol';

const db = loadContent();
// 2.5 cells/s in MoveSpeed's milli-cells/s scale.
const BASE_MILLI_PER_SEC = 2500;
// +30% speed, delivered through the stat's own response curve (rate_bp stage).
const SPEED_BONUS_BP = 3000;
// Flat +0.8 cells/s, the `add` stage.
const SPEED_BONUS_ADD = 800;

describe('energy blackout is a hard stop', () => {
  it('zeroes MoveSpeed when the battery is empty', () => {
    const speed = evaluateStat(MoveSpeed, BASE_MILLI_PER_SEC, 0, 0, [db.logistics.emptySpeedBp]);
    expect(speed).toBe(0);
  });

  it('cannot be revived by a rate_bp speed bonus', () => {
    const speed = evaluateStat(MoveSpeed, BASE_MILLI_PER_SEC, 0, SPEED_BONUS_BP, [
      db.logistics.emptySpeedBp,
    ]);
    expect(speed).toBe(0);
  });

  it('cannot be revived by a mult_bp speed bonus', () => {
    // Faction-level bonuses land in the same multiplicative stage as the
    // blackout factor, so the product stays zero regardless of order.
    const speed = evaluateStat(MoveSpeed, BASE_MILLI_PER_SEC, 0, 0, [
      db.logistics.emptySpeedBp,
      SPEED_BONUS_BP,
    ]);
    expect(speed).toBe(0);
  });

  it('cannot be revived by an additive speed bonus', () => {
    const speed = evaluateStat(MoveSpeed, BASE_MILLI_PER_SEC + SPEED_BONUS_ADD, 0, 0, [
      db.logistics.emptySpeedBp,
    ]);
    expect(speed).toBe(0);
  });

  it('keeps the low-battery band mobile so a limping unit can still reach cover', () => {
    const speed = evaluateStat(MoveSpeed, BASE_MILLI_PER_SEC, 0, 0, [db.logistics.lowSpeedBp]);
    expect(speed).toBeGreaterThan(0);
  });
});
