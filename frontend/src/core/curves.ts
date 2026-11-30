import {
  assertSafeInteger,
  BASIS_POINTS_ONE,
  expMicro,
  floorDivBig,
  lnMilliBig,
  MILLI,
} from './int';

// Curve evaluation mode: multiplicative around 10000 bp or additive offset.
type CurveMode = 'mul' | 'offset';

// Deterministic fixed-point response curve specification for a stat's rate_bp lane.
export type CurveSpec =
  | { readonly kind: 'linear'; readonly mode?: CurveMode; readonly scaleBp?: number }
  | {
      readonly kind: 'hyperbolic';
      readonly mode?: CurveMode;
      readonly capBp: number;
      readonly halfAtBp: number;
    }
  | {
      readonly kind: 'log';
      readonly mode?: CurveMode;
      readonly scaleBp: number;
      readonly pivotBp?: number;
    }
  | {
      readonly kind: 'sigmoid';
      readonly mode?: CurveMode;
      readonly maxGainBp: number;
      readonly slopeBp: number;
    }
  | {
      readonly kind: 'tanh';
      readonly mode?: CurveMode;
      readonly maxGainBp: number;
      readonly slopeBp: number;
    };

const DEFAULT_MUL_CURVE: CurveSpec = { kind: 'linear', mode: 'mul' };
const DEFAULT_OFFSET_CURVE: CurveSpec = { kind: 'linear', mode: 'offset' };

function assertNonNegativeInt(name: string, value: number): void {
  assertSafeInteger(value);
  if (value < 0) {
    throw new RangeError(`${name} must be >= 0, got ${value}`);
  }
}

function assertPositiveInt(name: string, value: number): void {
  assertSafeInteger(value);
  if (value <= 0) {
    throw new RangeError(`${name} must be > 0, got ${value}`);
  }
}

// Validate curve parameters at stat definition or evaluation time.
export function validateCurveSpec(curve: CurveSpec): void {
  switch (curve.kind) {
    case 'linear':
      assertNonNegativeInt('scaleBp', curve.scaleBp ?? BASIS_POINTS_ONE);
      return;
    case 'hyperbolic':
      assertNonNegativeInt('capBp', curve.capBp);
      assertPositiveInt('halfAtBp', curve.halfAtBp);
      return;
    case 'log':
      assertNonNegativeInt('scaleBp', curve.scaleBp);
      assertPositiveInt('pivotBp', curve.pivotBp ?? BASIS_POINTS_ONE);
      return;
    case 'sigmoid':
    case 'tanh':
      assertNonNegativeInt('maxGainBp', curve.maxGainBp);
      assertPositiveInt('slopeBp', curve.slopeBp);
      return;
  }
}

// Non-negative curve gain in basis points for xBp >= 0 (returns 0 at xBp = 0).
export function gainBp(curve: CurveSpec, xBp: number): number {
  if (import.meta.env.DEV) {
    assertNonNegativeInt('xBp', xBp);
    validateCurveSpec(curve);
  }
  if (xBp === 0) {
    return 0;
  }
  switch (curve.kind) {
    case 'linear': {
      const scaleBp = curve.scaleBp ?? BASIS_POINTS_ONE;
      return Number((BigInt(xBp) * BigInt(scaleBp)) / BigInt(BASIS_POINTS_ONE));
    }
    case 'hyperbolic':
      return Number((BigInt(curve.capBp) * BigInt(xBp)) / (BigInt(curve.halfAtBp) + BigInt(xBp)));
    case 'log': {
      const pivot = curve.pivotBp ?? BASIS_POINTS_ONE;
      const valueMilli = BigInt(MILLI) + (BigInt(xBp) * BigInt(MILLI)) / BigInt(pivot);
      return Number((BigInt(curve.scaleBp) * BigInt(lnMilliBig(valueMilli))) / BigInt(MILLI));
    }
    case 'sigmoid': {
      const uMicroBig = (BigInt(xBp) * 1_000_000n) / BigInt(curve.slopeBp);
      const e = uMicroBig >= 14_000_000n ? 0 : expMicro(-Number(uMicroBig));
      return Number((BigInt(curve.maxGainBp) * BigInt(1_000_000 - e)) / BigInt(1_000_000 + e));
    }
    case 'tanh': {
      const uMicroBig = (2n * BigInt(xBp) * 1_000_000n) / BigInt(curve.slopeBp);
      const e = uMicroBig >= 14_000_000n ? 0 : expMicro(-Number(uMicroBig));
      return Number((BigInt(curve.maxGainBp) * BigInt(1_000_000 - e)) / BigInt(1_000_000 + e));
    }
  }
}

function clampRateBp(rateBp: number): number {
  if (!Number.isFinite(rateBp)) {
    return 0;
  }
  const truncated = Math.trunc(rateBp);
  if (truncated > Number.MAX_SAFE_INTEGER) {
    return Number.MAX_SAFE_INTEGER;
  }
  if (truncated < -Number.MAX_SAFE_INTEGER) {
    return -Number.MAX_SAFE_INTEGER;
  }
  return truncated === 0 ? 0 : truncated;
}

// Evaluate a multiplicative curve in basis points (10000 = 1.0x).
export function evaluateCurveMulBp(curve: CurveSpec | undefined, rateBp: number): number {
  const c = curve ?? DEFAULT_MUL_CURVE;
  const clamped = clampRateBp(rateBp);
  if (import.meta.env.DEV) {
    assertSafeInteger(clamped);
    validateCurveSpec(c);
  }
  if (clamped === 0) {
    return BASIS_POINTS_ONE;
  }
  if (c.kind === 'linear') {
    const scaleBp = c.scaleBp ?? BASIS_POINTS_ONE;
    const delta = Number(floorDivBig(BigInt(clamped) * BigInt(scaleBp), BigInt(BASIS_POINTS_ONE)));
    return Math.max(0, BASIS_POINTS_ONE + delta);
  }
  if (clamped > 0) {
    return BASIS_POINTS_ONE + gainBp(c, clamped);
  }
  return Number(100_000_000n / (BigInt(BASIS_POINTS_ONE) + BigInt(gainBp(c, -clamped))));
}

// Evaluate an additive offset curve (0 at rateBp = 0, anti-symmetric around 0).
export function evaluateCurveOffset(curve: CurveSpec | undefined, rateBp: number): number {
  const c = curve ?? DEFAULT_OFFSET_CURVE;
  const clamped = clampRateBp(rateBp);
  if (import.meta.env.DEV) {
    assertSafeInteger(clamped);
    validateCurveSpec(c);
  }
  if (clamped === 0) {
    return 0;
  }
  if (clamped > 0) {
    return gainBp(c, clamped);
  }
  const neg = gainBp(c, -clamped);
  return neg === 0 ? 0 : -neg;
}
