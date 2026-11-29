import { describe, expect, it } from 'vitest';
import { toFactionId } from './faction';
import type { Snapshot } from './messages';
import {
  allStatDefs,
  defineStat,
  evaluateStat,
  FactionModifiersChannel,
  FactionUnlocksChannel,
  getStatDef,
  isContentUnlocked,
  matchesSubjectTags,
  snapshotFactionStat,
} from './stats';
import { formatModifierValue, summarizeStatModifiers } from './stats-format';
import { toTick } from './time';

function makeSnapshot(channels: Record<string, unknown> = {}): Snapshot {
  return {
    tick: toTick(0),
    observer: toFactionId(1),
    channels,
    events: [],
    layers: {},
    changedLayers: [],
  };
}

describe('stats registry', () => {
  it('registers stats, rejects invalid/duplicate ids, and sorts allStatDefs', () => {
    expect(() => defineStat('bad_id')).toThrow(/invalid stat id/);
    expect(() => defineStat('test:bad_bounds', { min: 10, max: 5 })).toThrow(RangeError);
    expect(() => defineStat('test:nan_min', { min: Number.NaN })).toThrow(RangeError);
    expect(() => defineStat('test:inf_min', { min: Number.NEGATIVE_INFINITY })).toThrow(RangeError);
    expect(() => defineStat('test:nan_max', { max: Number.NaN })).toThrow(RangeError);
    expect(() => defineStat('test:inf_max', { max: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() =>
      defineStat('test:bad_curve', { curve: { kind: 'hyperbolic', capBp: 100, halfAtBp: 0 } }),
    ).toThrow(RangeError);

    const b = defineStat('test:stat_b', { min: 0, quantize: 'floor' });
    const a = defineStat('test:stat_a');
    expect(getStatDef('test:stat_a')).toBe(a);
    expect(getStatDef('test:missing_stat')).toBeUndefined();
    expect(a.lowerIsBetter).toBe(false);
    expect(a.displayUnit).toBe('raw');
    // Idempotent when normalized spec matches (omitted defaults === explicit defaults).
    expect(defineStat('test:stat_a')).toBe(a);
    expect(
      defineStat('test:stat_a', {
        curve: { kind: 'linear', mode: 'mul', scaleBp: 10000 },
        quantize: 'none',
        lowerIsBetter: false,
        displayUnit: 'raw',
      }),
    ).toBe(a);
    // Throws when any normalized spec field differs.
    expect(() => defineStat('test:stat_a', { min: 0 })).toThrow(/duplicate stat id 'test:stat_a'/);
    expect(() => defineStat('test:stat_a', { max: 10 })).toThrow(/duplicate stat id 'test:stat_a'/);
    expect(() => defineStat('test:stat_a', { quantize: 'floor' })).toThrow(
      /duplicate stat id 'test:stat_a'/,
    );
    expect(() => defineStat('test:stat_a', { lowerIsBetter: true })).toThrow(
      /duplicate stat id 'test:stat_a'/,
    );
    expect(() => defineStat('test:stat_a', { displayUnit: 'milli' })).toThrow(
      /duplicate stat id 'test:stat_a'/,
    );
    expect(() => defineStat('test:stat_a', { curve: { kind: 'linear', scaleBp: 5000 } })).toThrow(
      /duplicate stat id 'test:stat_a'/,
    );
    expect(() => defineStat('test:stat_a', { curve: { kind: 'linear', mode: 'offset' } })).toThrow(
      /duplicate stat id 'test:stat_a'/,
    );

    const logStat = defineStat('test:stat_log', {
      curve: { kind: 'log', scaleBp: 5000 },
      lowerIsBetter: true,
      displayUnit: 'bp',
    });
    expect(
      defineStat('test:stat_log', {
        curve: { kind: 'log', mode: 'mul', scaleBp: 5000, pivotBp: 10000 },
        lowerIsBetter: true,
        displayUnit: 'bp',
      }),
    ).toBe(logStat);
    expect(() =>
      defineStat('test:stat_log', {
        curve: { kind: 'log', scaleBp: 5000, pivotBp: 20000 },
        lowerIsBetter: true,
        displayUnit: 'bp',
      }),
    ).toThrow(/duplicate stat id 'test:stat_log'/);

    const ids = allStatDefs().map((s) => s.id);
    expect(ids.indexOf('test:stat_a')).toBeLessThan(ids.indexOf('test:stat_b'));
    expect(b.quantize).toBe('floor');
  });
});

describe('evaluateStat', () => {
  it('runs the 4-stage pipeline in mul and offset modes', () => {
    const dmg = defineStat('test:eval_dmg', {
      curve: { kind: 'hyperbolic', mode: 'mul', capBp: 20000, halfAtBp: 10000 },
      min: 1,
      quantize: 'floor',
    });
    // base=100, add=50 => 150; rateBp=10000 => hyperbolic gain=10000 => 2.0x => 300;
    // mult=[-5000, 2000] => *0.5 * 1.2 = 180.
    expect(evaluateStat(dmg, 100, 50, 10000, [-5000, 2000])).toBe(180);
    // Clamped to min=1 when mult has <= -10000.
    expect(evaluateStat(dmg, 100, 50, 10000, [2000, -10000])).toBe(1);

    const crit = defineStat('test:eval_crit', {
      curve: { kind: 'tanh', mode: 'offset', maxGainBp: 5000, slopeBp: 10000 },
      min: 0,
      max: 10000,
      quantize: 'round',
    });
    // Base = 0, add = 500, rateBp = 10000 => +7615? Wait: maxGainBp=5000 => 5000 * 7615 / 10000 = 3807.
    expect(evaluateStat(crit, 0, 500, 10000, [])).toBe(4307);
    expect(evaluateStat(crit, 0, 0, -100000, [])).toBe(0);
    expect(evaluateStat(crit, 0, 9000, 10000, [5000])).toBe(10000);
  });

  it('keeps BigInt mult_bp 100% permutation-invariant for integers and floats', () => {
    const speed = defineStat('test:eval_speed', { min: 0.01 });
    const multA = [1500, -3333, 2500, -1000, 777];
    const multB = [777, 2500, -1000, 1500, -3333];
    const multC = [-3333, 777, 1500, -1000, 2500];

    const rA = evaluateStat(speed, 0.15, 0.05, 3000, multA);
    const rB = evaluateStat(speed, 0.15, 0.05, 3000, multB);
    const rC = evaluateStat(speed, 0.15, 0.05, 3000, multC);
    expect(rA).toBe(rB);
    expect(rB).toBe(rC);
    expect(rA).toBeGreaterThan(0.15);

    const range = defineStat('test:eval_range');
    expect(evaluateStat(range, 7.5, 0, 0, [2000, -2500])).toBe(
      evaluateStat(range, 7.5, 0, 0, [-2500, 2000]),
    );
    expect(evaluateStat(range, 7.5, 0, 0, [2000, -2500])).toBeCloseTo(6.75, 10);
  });

  it('quantizes exact rationals without float-boundary off-by-one and normalizes -0', () => {
    const floored = defineStat('test:q_floor', { quantize: 'floor' });
    const ceiled = defineStat('test:q_ceil', { quantize: 'ceil' });
    const rounded = defineStat('test:q_round', { quantize: 'round' });

    // 50000 * 0.6667 = 33335 exact
    expect(evaluateStat(floored, 50000, 0, 0, [-3333])).toBe(33335);
    // 100 * 0.9999^5 = 99.950009999...
    const fiveTiny = [-1, -1, -1, -1, -1];
    expect(evaluateStat(floored, 100, 0, 0, fiveTiny)).toBe(99);
    expect(evaluateStat(ceiled, 100, 0, 0, fiveTiny)).toBe(100);
    expect(evaluateStat(rounded, 100, 0, 0, fiveTiny)).toBe(100);

    // -0.5 => ceil/round = 0 (not -0), floor = -1
    expect(Object.is(evaluateStat(ceiled, -1, 0, 0, [-5000]), 0)).toBe(true);
    expect(Object.is(evaluateStat(rounded, -1, 0, 0, [-5000]), 0)).toBe(true);
    expect(evaluateStat(floored, -1, 0, 0, [-5000])).toBe(-1);
    expect(Object.is(evaluateStat(floored, -5, 5, 0, []), 0)).toBe(true);
  });

  it('handles deep mult_bp stacks without Infinity/Infinity NaN and treats 0 bp as identity', () => {
    const deep = defineStat('test:deep_mult', { min: 0.5, max: 1000 });
    const eightyMods = Array.from({ length: 80 }, () => 100);
    const deepVal = evaluateStat(deep, 100, 0, 0, eightyMods);
    expect(Number.isFinite(deepVal)).toBe(true);
    expect(deepVal).toBeGreaterThan(220);
    expect(deepVal).toBeLessThan(223);

    const offStat = defineStat('test:zero_mult_off', {
      curve: { kind: 'linear', mode: 'offset' },
    });
    expect(evaluateStat(deep, 1.123456789012345, 0, 0, [0, 0])).toBe(
      evaluateStat(deep, 1.123456789012345, 0, 0, []),
    );
    expect(evaluateStat(offStat, 3.14159265358979, 0.5, 1000, [0])).toBe(
      evaluateStat(offStat, 3.14159265358979, 0.5, 1000, []),
    );
    expect(
      evaluateStat(
        deep,
        100,
        0,
        0,
        Array.from({ length: 100 }, () => 0),
      ),
    ).toBe(100);

    // Bit-for-bit parity between [0] and [] on 0.9 (9 * 1000 / 10000).
    const unbounded = defineStat('test:unbounded_parity');
    expect(Object.is(evaluateStat(unbounded, 9, 0, -9000, [0]), 0.9)).toBe(true);
    expect(evaluateStat(unbounded, 9, 0, -9000, [0])).toBe(
      evaluateStat(unbounded, 9, 0, -9000, []),
    );

    // Tiny non-zero fractions like 1e-16 are preserved rather than flushed to 0.
    expect(evaluateStat(unbounded, 1, 0, 0, [-9999, -9999, -9999, -9999])).toBe(1e-16);
    expect(evaluateStat(unbounded, -1, 0, 0, [-9999, -9999, -9999, -9999])).toBe(-1e-16);

    // Huge quotients on unbounded stats clamp to finite Number.MAX_VALUE instead of Infinity.
    const hugeMults = Array.from({ length: 110 }, () => 10_000_000);
    const flooredHuge = defineStat('test:huge_floor', { quantize: 'floor' });
    const ceiledHuge = defineStat('test:huge_ceil', { quantize: 'ceil' });
    const roundedHuge = defineStat('test:huge_round', { quantize: 'round' });
    expect(evaluateStat(unbounded, 100, 0, 0, hugeMults)).toBe(Number.MAX_VALUE);
    expect(evaluateStat(unbounded, -100, 0, 0, hugeMults)).toBe(-Number.MAX_VALUE);
    expect(evaluateStat(flooredHuge, 100, 0, 0, hugeMults)).toBe(Number.MAX_VALUE);
    expect(evaluateStat(ceiledHuge, -100, 0, 0, hugeMults)).toBe(-Number.MAX_VALUE);
    expect(evaluateStat(roundedHuge, 100, 0, 0, hugeMults)).toBe(Number.MAX_VALUE);
  });

  it('sanitizes non-finite inputs without throwing or returning NaN/Infinity', () => {
    const stat = defineStat('test:sanitize_eval');
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(Number.isFinite(evaluateStat(stat, bad, 0, 0, []))).toBe(true);
      expect(Number.isFinite(evaluateStat(stat, 10, bad, 0, []))).toBe(true);
      expect(Number.isFinite(evaluateStat(stat, 10, 0, bad, []))).toBe(true);
      expect(Number.isFinite(evaluateStat(stat, 10, 0, 0, [bad]))).toBe(true);
      expect(Number.isFinite(evaluateStat(stat, 10, 0, 0, [bad, 2000]))).toBe(true);
    }
    expect(evaluateStat(stat, Number.MAX_VALUE, Number.MAX_VALUE, 0, [])).toBe(Number.MAX_VALUE);
    expect(evaluateStat(stat, Number.MAX_VALUE, 0, 10000, [])).toBe(Number.MAX_VALUE);
    expect(evaluateStat(stat, Number.MAX_VALUE, 0, -10000, [])).toBe(0);
  });
});

describe('matchesSubjectTags & snapshot helpers', () => {
  it('matches subject tags with empty-matches-all and AND semantics', () => {
    expect(matchesSubjectTags(undefined, undefined)).toBe(true);
    expect(matchesSubjectTags([], undefined)).toBe(true);
    expect(matchesSubjectTags(['frontline_td:role.combat'], undefined)).toBe(false);
    expect(matchesSubjectTags(['frontline_td:role.combat'], [])).toBe(false);
    expect(
      matchesSubjectTags(
        ['frontline_td:role.miner', 'frontline_td:role.miner'],
        ['frontline_td:role.miner'],
      ),
    ).toBe(true);
    expect(
      matchesSubjectTags(
        ['frontline_td:role.combat', 'frontline_td:move.wheeled'],
        ['frontline_td:move.wheeled', 'frontline_td:kind.unit', 'frontline_td:role.combat'],
      ),
    ).toBe(true);
    expect(
      matchesSubjectTags(
        ['frontline_td:role.combat', 'frontline_td:move.tracked'],
        ['frontline_td:kind.unit', 'frontline_td:role.combat'],
      ),
    ).toBe(false);
  });

  it('evaluates snapshotFactionStat and isContentUnlocked consistently', () => {
    const hp = defineStat('test:snap_hp', { min: 1, quantize: 'floor' });
    expect(snapshotFactionStat(null, 1, hp, 1000)).toBe(1000);
    expect(isContentUnlocked(null, undefined)).toBe(true);
    expect(isContentUnlocked(null, 'frontline_td:tech.armor')).toBe(false);

    const snap = makeSnapshot({
      [FactionModifiersChannel.id]: {
        epoch: 3,
        byFaction: {
          1: [
            {
              domain: 'frontline_td:tech',
              stat: 'test:snap_hp',
              op: 'add',
              value: 200,
              source: 'frontline_td:tech.plating',
              tags: ['frontline_td:kind.unit'],
              visibility: 'all',
            },
            {
              domain: 'frontline_td:tech',
              stat: 'test:snap_hp',
              op: 'rate_bp',
              value: 2500,
              source: 'frontline_td:tech.hull',
              tags: [],
              visibility: 'faction',
            },
            {
              domain: 'frontline_td:power',
              stat: 'test:snap_hp',
              op: 'mult_bp',
              value: -2000,
              source: 'frontline_td:power.low',
              tags: ['frontline_td:role.turret'],
              visibility: 'all',
            },
          ],
          2: [
            {
              domain: 'frontline_td:tech',
              stat: 'test:snap_hp',
              op: 'add',
              value: 9999,
              source: 'frontline_td:tech.enemy',
              tags: [],
              visibility: 'all',
            },
          ],
        },
      },
      [FactionUnlocksChannel.id]: {
        epoch: 2,
        unlocks: ['frontline_td:tech.armor'],
      },
    });

    // Unit gets +200 add and +2500 rate_bp => (1000 + 200) * 1.25 = 1500 (no turret mult).
    expect(snapshotFactionStat(snap, 1, hp, 1000, ['frontline_td:kind.unit'])).toBe(1500);
    // Turret lacks kind.unit => gets +2500 rate_bp and -2000 mult_bp => 1000 * 1.25 * 0.8 = 1000.
    expect(snapshotFactionStat(snap, 1, hp, 1000, ['frontline_td:role.turret'])).toBe(1000);
    // Missing faction falls back to base.
    expect(snapshotFactionStat(snap, 3, hp, 1000)).toBe(1000);

    expect(isContentUnlocked(snap, undefined)).toBe(true);
    expect(isContentUnlocked(snap, 'frontline_td:tech.armor')).toBe(true);
    expect(isContentUnlocked(snap, 'frontline_td:tech.missiles')).toBe(false);
  });

  it('accumulates snapshotFactionStat add and rateBp with order-independent BigInt', () => {
    const bigStat = defineStat('test:snap_bigint');
    const makeBigSnap = (order: number[]) =>
      makeSnapshot({
        [FactionModifiersChannel.id]: {
          epoch: 1,
          byFaction: {
            1: order.map((value, idx) => ({
              domain: 'frontline_td:tech',
              stat: bigStat.id,
              op: 'add' as const,
              value,
              source: `frontline_td:tech.s${idx}`,
              tags: [],
              visibility: 'all' as const,
            })),
          },
        },
      });
    const a = snapshotFactionStat(
      makeBigSnap([Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER]),
      1,
      bigStat,
      0,
    );
    const b = snapshotFactionStat(
      makeBigSnap([-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]),
      1,
      bigStat,
      0,
    );
    expect(a).toBe(Number.MAX_SAFE_INTEGER);
    expect(b).toBe(a);
  });
});

describe('formatModifierValue & summarizeStatModifiers', () => {
  it('formats rate_bp, mult_bp, and all 5 add displayUnits', () => {
    expect(formatModifierValue(undefined, 'rate_bp', 0)).toBe('+0%');
    expect(formatModifierValue(undefined, 'rate_bp', 1500)).toBe('+15%');
    expect(formatModifierValue(undefined, 'rate_bp', -125)).toBe('-1.3%');
    expect(formatModifierValue(undefined, 'rate_bp', 3)).toBe('+0.03%');
    expect(formatModifierValue(undefined, 'rate_bp', 0.1)).toBe('+0.1bp');
    expect(formatModifierValue(undefined, 'mult_bp', 2000)).toBe('×120%');
    expect(formatModifierValue(undefined, 'mult_bp', -15000)).toBe('×0%');

    const rawStat = defineStat('test:fmt_raw', { displayUnit: 'raw' });
    expect(formatModifierValue(rawStat, 'add', 2)).toBe('+2');
    expect(formatModifierValue(rawStat, 'add', -1.5)).toBe('-1.5');
    expect(formatModifierValue(rawStat, 'add', 0)).toBe('+0');
    expect(formatModifierValue(undefined, 'add', -0)).toBe('+0');

    const milliStat = defineStat('test:fmt_milli', { displayUnit: 'milli' });
    expect(formatModifierValue(milliStat, 'add', 1500)).toBe('+1.5');
    expect(formatModifierValue(milliStat, 'add', 2000)).toBe('+2');
    expect(formatModifierValue(milliStat, 'add', -500)).toBe('-0.5');
    expect(formatModifierValue(milliStat, 'add', 0)).toBe('+0');

    const bpStat = defineStat('test:fmt_bp', { displayUnit: 'bp' });
    expect(formatModifierValue(bpStat, 'add', 1000)).toBe('+10%');
    expect(formatModifierValue(bpStat, 'add', -2500)).toBe('-25%');
    expect(formatModifierValue(bpStat, 'add', 0)).toBe('+0%');

    const perTickStat = defineStat('test:fmt_per_tick', { displayUnit: 'per_tick' });
    expect(formatModifierValue(perTickStat, 'add', 0.05)).toBe('+1');
    expect(formatModifierValue(perTickStat, 'add', -0.025)).toBe('-0.5');

    const ticksStat = defineStat('test:fmt_ticks', { displayUnit: 'ticks' });
    expect(formatModifierValue(ticksStat, 'add', -40)).toBe('-2s');
    expect(formatModifierValue(ticksStat, 'add', 20)).toBe('+1s');
    expect(formatModifierValue(ticksStat, 'add', 0)).toBe('+0s');
  });

  it('summarizes 3-stage modifiers in mul and offset modes with lowerIsBetter', () => {
    const dmg = defineStat('test:sum_dmg', {
      curve: { kind: 'hyperbolic', mode: 'mul', capBp: 20000, halfAtBp: 10000 },
      displayUnit: 'milli',
    });
    expect(
      summarizeStatModifiers(dmg, [
        { op: 'add', value: 1500 },
        { op: 'rate_bp', value: 10000 },
        { op: 'mult_bp', value: 2000 },
      ]),
    ).toEqual({ text: '+1.5 ×240%', beneficial: 1 });

    // Opposing add (+1.5) and mul (×50% -> -1) yields neutral (0); neutral mul preserves add sign.
    expect(
      summarizeStatModifiers(dmg, [
        { op: 'add', value: 1500 },
        { op: 'mult_bp', value: -5000 },
      ]),
    ).toEqual({ text: '+1.5 ×50%', beneficial: 0 });
    expect(
      summarizeStatModifiers(dmg, [
        { op: 'add', value: 1500 },
        { op: 'mult_bp', value: 0 },
      ]),
    ).toEqual({ text: '+1.5 ×100%', beneficial: 1 });
    expect(summarizeStatModifiers(dmg, [{ op: 'add', value: 2000 }])).toEqual({
      text: '+2',
      beneficial: 1,
    });
    expect(summarizeStatModifiers(dmg, [{ op: 'mult_bp', value: -2000 }])).toEqual({
      text: '×80%',
      beneficial: -1,
    });

    const cost = defineStat('test:sum_cost', {
      lowerIsBetter: true,
      displayUnit: 'bp',
    });
    expect(
      summarizeStatModifiers(cost, [
        { op: 'add', value: -1000 },
        { op: 'mult_bp', value: -2000 },
      ]),
    ).toEqual({ text: '-10% ×80%', beneficial: 1 });
    expect(summarizeStatModifiers(cost, [{ op: 'rate_bp', value: 2500 }])).toEqual({
      text: '×125%',
      beneficial: -1,
    });

    const breather = defineStat('test:sum_breather', {
      curve: { kind: 'linear', mode: 'offset' },
      lowerIsBetter: true,
      displayUnit: 'ticks',
    });
    expect(
      summarizeStatModifiers(breather, [
        { op: 'add', value: -20 },
        { op: 'rate_bp', value: -20 },
      ]),
    ).toEqual({ text: '-2s', beneficial: 1 });
    expect(
      summarizeStatModifiers(breather, [
        { op: 'add', value: 20 },
        { op: 'rate_bp', value: -20 },
        { op: 'mult_bp', value: 2000 },
      ]),
    ).toEqual({ text: '×120%', beneficial: -1 });

    // Sub-0.5% multiplier formatting and bp-precise beneficial direction on lowerIsBetter.
    expect(
      summarizeStatModifiers(cost, [
        { op: 'mult_bp', value: -20 },
        { op: 'mult_bp', value: -19 },
      ]),
    ).toEqual({
      text: '×100%',
      beneficial: 1,
    });
    expect(summarizeStatModifiers(dmg, [{ op: 'mult_bp', value: -9960 }])).toEqual({
      text: '×0.4%',
      beneficial: -1,
    });
    expect(summarizeStatModifiers(dmg, [{ op: 'mult_bp', value: -9995 }])).toEqual({
      text: '×0.05%',
      beneficial: -1,
    });

    // Offset mode with mult_bp combines addSign & mulSign cleanly (including ×0%).
    expect(
      summarizeStatModifiers(breather, [
        { op: 'add', value: -20 },
        { op: 'mult_bp', value: 2000 },
      ]),
    ).toEqual({ text: '-1s ×120%', beneficial: 0 });
    expect(
      summarizeStatModifiers(breather, [
        { op: 'add', value: -20 },
        { op: 'mult_bp', value: -10000 },
      ]),
    ).toEqual({ text: '-1s ×0%', beneficial: 1 });

    // Huge stacks and non-finite inputs never produce NaN or Infinity text.
    const huge = summarizeStatModifiers(dmg, [
      { op: 'add', value: Number.NaN },
      { op: 'rate_bp', value: Number.POSITIVE_INFINITY },
      { op: 'mult_bp', value: 1e12 },
      { op: 'mult_bp', value: 1e12 },
    ]);
    expect(huge.text).not.toMatch(/NaN|Infinity/);
    expect(huge.beneficial).toBe(1);

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(formatModifierValue(dmg, 'add', bad)).toBe('+0');
      expect(formatModifierValue(dmg, 'rate_bp', bad)).toBe('+0%');
      expect(formatModifierValue(dmg, 'mult_bp', bad)).toBe('×100%');
    }
    expect(formatModifierValue(dmg, 'mult_bp', 1e20)).not.toMatch(/Infinity/);
  });
});
