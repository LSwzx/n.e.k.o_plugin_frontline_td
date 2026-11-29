import { describe, expect, it } from 'vitest';
import {
  evaluateCurveMulBp,
  evaluateCurveOffset,
  gainBp,
  validateCurveSpec,
  type CurveSpec,
} from './curves';

describe('curves', () => {
  it('validates invalid curve parameters', () => {
    expect(() => {
      validateCurveSpec({ kind: 'hyperbolic', capBp: 10000, halfAtBp: 0 });
    }).toThrow(RangeError);
    expect(() => {
      validateCurveSpec({ kind: 'hyperbolic', capBp: -1, halfAtBp: 5000 });
    }).toThrow(RangeError);
    expect(() => {
      validateCurveSpec({ kind: 'log', scaleBp: 5000, pivotBp: 0 });
    }).toThrow(RangeError);
    expect(() => {
      validateCurveSpec({ kind: 'sigmoid', maxGainBp: 5000, slopeBp: -10 });
    }).toThrow(RangeError);
    expect(() => {
      validateCurveSpec({ kind: 'tanh', maxGainBp: 5000, slopeBp: 0 });
    }).toThrow(RangeError);
    expect(() => {
      validateCurveSpec({ kind: 'linear', scaleBp: -100 });
    }).toThrow(RangeError);
  });

  it('linear curve scales linearly in mul and offset modes', () => {
    expect(evaluateCurveMulBp(undefined, 0)).toBe(10000);
    expect(evaluateCurveMulBp(undefined, 2500)).toBe(12500);
    expect(evaluateCurveMulBp(undefined, -4000)).toBe(6000);
    expect(evaluateCurveMulBp(undefined, -15000)).toBe(0);
    expect(evaluateCurveMulBp({ kind: 'linear', scaleBp: 5000 }, 2000)).toBe(11000);

    expect(evaluateCurveOffset(undefined, 0)).toBe(0);
    expect(evaluateCurveOffset(undefined, 2500)).toBe(2500);
    expect(evaluateCurveOffset(undefined, -2500)).toBe(-2500);
    expect(evaluateCurveOffset({ kind: 'linear', scaleBp: 5000 }, -2000)).toBe(-1000);
  });

  it('hyperbolic curve approaches capBp and is reciprocal-symmetric for negative mul', () => {
    const curve: CurveSpec = { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 };
    expect(gainBp(curve, 0)).toBe(0);
    expect(gainBp(curve, 10000)).toBe(10000);
    expect(gainBp(curve, 1_000_000)).toBeLessThan(20000);
    expect(gainBp(curve, 1_000_000)).toBeGreaterThan(19000);
    expect(evaluateCurveMulBp(curve, 10000)).toBe(20000);
    // Negative rateBp: 1e8 / (10000 + gainBp(10000)) = 1e8 / 20000 = 5000 (pole-free!).
    expect(evaluateCurveMulBp(curve, -10000)).toBe(5000);
    expect(evaluateCurveMulBp(curve, -10_000_000)).toBeGreaterThan(0);
    expect(evaluateCurveMulBp(curve, -10_000_000)).toBeLessThanOrEqual(10000);
    expect(evaluateCurveOffset(curve, -10000)).toBe(-10000);
  });

  it('hyperbolic handles large products without safe integer overflow', () => {
    const curve: CurveSpec = { kind: 'hyperbolic', capBp: 100_000_000, halfAtBp: 10_000 };
    expect(gainBp(curve, 200_000_000)).toBe(99_995_000);
  });

  it('log curve starts at 0 and grows logarithmically', () => {
    const curve: CurveSpec = { kind: 'log', scaleBp: 10000, pivotBp: 10000 };
    expect(gainBp(curve, 0)).toBe(0);
    // ln(2) * 1000 = 693 -> 10000 * 693 / 1000 = 6930.
    expect(gainBp(curve, 10000)).toBe(6930);
    // Monotonically diminishing returns.
    const g1 = gainBp(curve, 10000);
    const g2 = gainBp(curve, 20000);
    const g3 = gainBp(curve, 30000);
    expect(g2 - g1).toBeLessThan(g1);
    expect(g3 - g2).toBeLessThan(g2 - g1);
    expect(evaluateCurveMulBp(curve, -10000)).toBe(Math.floor(100_000_000 / 16930));
  });

  it('sigmoid and tanh saturate smoothly and tanh rises faster than sigmoid', () => {
    const sig: CurveSpec = { kind: 'sigmoid', maxGainBp: 10000, slopeBp: 10000 };
    const th: CurveSpec = { kind: 'tanh', maxGainBp: 10000, slopeBp: 10000 };

    expect(gainBp(sig, 0)).toBe(0);
    expect(gainBp(th, 0)).toBe(0);
    // At x = slope, sigmoid uses e^-1 (~0.367879), tanh uses e^-2 (~0.135335).
    expect(gainBp(sig, 10000)).toBe(4621);
    expect(gainBp(th, 10000)).toBe(7615);
    expect(gainBp(th, 10000)).toBeGreaterThan(gainBp(sig, 10000));

    // Saturation at large inputs.
    expect(gainBp(sig, 1_000_000)).toBe(10000);
    expect(gainBp(th, 1_000_000)).toBe(10000);

    // Anti-symmetry in offset mode and reciprocal symmetry in mul mode.
    expect(evaluateCurveOffset(th, -10000)).toBe(-7615);
    expect(evaluateCurveMulBp(th, -10000)).toBe(Math.floor(100_000_000 / 17615));
    expect(Object.is(evaluateCurveOffset(th, 0), 0)).toBe(true);
  });

  it('all curves are monotonic in rateBp', () => {
    const curves: CurveSpec[] = [
      { kind: 'linear', scaleBp: 10000 },
      { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 },
      { kind: 'log', scaleBp: 10000, pivotBp: 10000 },
      { kind: 'sigmoid', maxGainBp: 10000, slopeBp: 10000 },
      { kind: 'tanh', maxGainBp: 10000, slopeBp: 10000 },
    ];
    for (const c of curves) {
      let prevMul = evaluateCurveMulBp(c, -50000);
      let prevOff = evaluateCurveOffset(c, -50000);
      for (let r = -45000; r <= 50000; r += 5000) {
        const curMul = evaluateCurveMulBp(c, r);
        const curOff = evaluateCurveOffset(c, r);
        expect(curMul).toBeGreaterThanOrEqual(prevMul);
        expect(curOff).toBeGreaterThanOrEqual(prevOff);
        prevMul = curMul;
        prevOff = curOff;
      }
    }
  });

  it('clamps extreme rateBp sums to [-MAX_SAFE_INTEGER, MAX_SAFE_INTEGER] without overflow', () => {
    const logCurve: CurveSpec = { kind: 'log', scaleBp: 10000, pivotBp: 1 };
    expect(gainBp(logCurve, Number.MAX_SAFE_INTEGER)).toBeGreaterThan(300_000);

    const curves: CurveSpec[] = [
      { kind: 'linear', scaleBp: 10000 },
      { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 },
      logCurve,
      { kind: 'sigmoid', maxGainBp: 10000, slopeBp: 10000 },
      { kind: 'tanh', maxGainBp: 10000, slopeBp: 10000 },
    ];
    const extremePos = Number.MAX_SAFE_INTEGER * 2;
    const extremeNeg = -Number.MAX_SAFE_INTEGER * 2;
    for (const c of curves) {
      expect(evaluateCurveMulBp(c, extremePos)).toBe(
        evaluateCurveMulBp(c, Number.MAX_SAFE_INTEGER),
      );
      expect(evaluateCurveMulBp(c, extremeNeg)).toBe(
        evaluateCurveMulBp(c, -Number.MAX_SAFE_INTEGER),
      );
      expect(evaluateCurveOffset(c, extremePos)).toBe(
        evaluateCurveOffset(c, Number.MAX_SAFE_INTEGER),
      );
      expect(evaluateCurveOffset(c, extremeNeg)).toBe(
        evaluateCurveOffset(c, -Number.MAX_SAFE_INTEGER),
      );
    }
  });

  it('sanitizes non-finite and fractional rateBp inputs without throwing', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0]) {
      expect(evaluateCurveMulBp(undefined, bad)).toBe(10000);
      expect(evaluateCurveOffset(undefined, bad)).toBe(0);
    }
    expect(evaluateCurveMulBp(undefined, 2500.9)).toBe(12500);
    expect(evaluateCurveOffset(undefined, -1234.7)).toBe(-1234);
  });
});
