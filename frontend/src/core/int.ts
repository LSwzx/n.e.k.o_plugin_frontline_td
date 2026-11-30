export const MILLI = 1000;
export const BASIS_POINTS_ONE = 10000;

export function assertSafeInteger(n: number): void {
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`expected a safe integer, got ${n}`);
  }
}

// True floor division (rounds toward -Infinity, unlike Math.trunc division).
export function floorDiv(a: number, b: number): number {
  if (import.meta.env.DEV) {
    assertSafeInteger(a);
    assertSafeInteger(b);
    if (b === 0) {
      throw new RangeError('floorDiv: divisor must not be zero');
    }
  }
  return Math.floor(a / b);
}

// floor(a * b / c); the intermediate product must stay a safe integer.
export function mulDiv(a: number, b: number, c: number): number {
  const product = a * b;
  if (import.meta.env.DEV) {
    assertSafeInteger(a);
    assertSafeInteger(b);
    assertSafeInteger(c);
    assertSafeInteger(product);
    if (c === 0) {
      throw new RangeError('mulDiv: divisor must not be zero');
    }
  }
  return Math.floor(product / c);
}

export function applyBasisPoints(quantity: number, basisPoints: number): number {
  return mulDiv(quantity, basisPoints, BASIS_POINTS_ONE);
}

const LN2_MICRO = 693147; // round(ln(2) * 1e6)

// BigInt core for lnMilli so SafeInteger inputs up to MAX_SAFE_INTEGER and
// large log-curve ratios never overflow valueMilli * 1000.
export function lnMilliBig(valueMilli: bigint): number {
  if (valueMilli <= 1000n) {
    return 0;
  }
  let mantissaBig = valueMilli * 1000n; // micro units
  let halvings = 0;
  while (mantissaBig >= 2_000_000n) {
    mantissaBig >>= 1n;
    halvings += 1;
  }
  const mantissa = Number(mantissaBig);
  // z = (y - 1) / (y + 1) ∈ [0, 1/3) in micro units.
  const z = Math.floor(((mantissa - 1_000_000) * 1_000_000) / (mantissa + 1_000_000));
  const z2 = Math.floor((z * z) / 1_000_000);
  let term = z;
  let sum = 0;
  for (let i = 1; term > 0; i += 2) {
    sum += Math.floor(term / i);
    term = Math.floor((term * z2) / 1_000_000);
  }
  const lnMicro = 2 * sum + halvings * LN2_MICRO;
  return Math.floor((lnMicro + 500) / MILLI);
}

// round(1000 * ln(valueMilli / 1000)) for valueMilli >= 1000, integer-only
// (no Math.log — ADR 0006): the mantissa is range-reduced to [1, 2) in
// micro units by repeated halving, then ln(y) = 2·atanh((y−1)/(y+1))
// is summed as a fixed-point series. Error is a few micro — always well
// inside the ±1 milli rounding bound.
export function lnMilli(valueMilli: number): number {
  if (import.meta.env.DEV) {
    assertSafeInteger(valueMilli);
    if (valueMilli < MILLI) {
      throw new RangeError(`lnMilli expects valueMilli >= ${MILLI}, got ${valueMilli}`);
    }
  }
  return lnMilliBig(BigInt(valueMilli));
}

const LN2_PICO = 693_147_180_560n; // round(ln(2) * 1e12)
const EXP_PICO_SCALE = 1_000_000_000_000n;
const EXP_MIN_X_MICRO = -14_000_000;
const EXP_MAX_X_MICRO = 20_000_000;
const EXP_MAX_RESULT = 485_165_195_409_790; // round(1e6 * e^20)

export function floorDivBig(a: bigint, b: bigint): bigint {
  return a >= 0n ? a / b : -((-a + b - 1n) / b);
}

// round(1e6 * e^(xMicro / 1e6)), integer-only (no Math.exp / **).
export function expMicro(xMicro: number): number {
  if (import.meta.env.DEV) {
    assertSafeInteger(xMicro);
  }
  if (xMicro <= EXP_MIN_X_MICRO) {
    return 0;
  }
  if (xMicro >= EXP_MAX_X_MICRO) {
    return EXP_MAX_RESULT;
  }
  const xPico = BigInt(xMicro) * 1_000_000n;
  const k = Number((xPico >= 0n ? xPico + LN2_PICO / 2n : xPico - LN2_PICO / 2n) / LN2_PICO);
  const r = xPico - BigInt(k) * LN2_PICO;
  // 8-term integer Horner Taylor series for e^(r / 1e12) in pico units.
  let acc = EXP_PICO_SCALE;
  for (let n = 8n; n >= 1n; n -= 1n) {
    acc = EXP_PICO_SCALE + floorDivBig(r * acc, n * EXP_PICO_SCALE);
  }
  let scale = 1n;
  const steps = k >= 0 ? k : -k;
  for (let i = 0; i < steps; i += 1) {
    scale *= 2n;
  }
  const scaledPico = k >= 0 ? acc * scale : acc / scale;
  return Number((scaledPico + 500_000n) / 1_000_000n);
}
