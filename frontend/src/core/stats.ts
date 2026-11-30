import { parseContentId } from './content-id';
import {
  evaluateCurveMulBp,
  evaluateCurveOffset,
  validateCurveSpec,
  type CurveSpec,
} from './curves';
import { BASIS_POINTS_ONE, floorDivBig } from './int';
import { defineSnapshotChannel, readChannel, type Snapshot } from './messages';

// Supported modifier operations in the three-stage stat evaluation pipeline.
export type ModifierOp = 'add' | 'rate_bp' | 'mult_bp';

// Quantization mode applied after clamping at Stage 4 of stat evaluation.
type StatQuantize = 'none' | 'floor' | 'round' | 'ceil';

// Display unit for formatting additive modifiers in UI/inspector summaries.
type StatDisplayUnit = 'raw' | 'milli' | 'bp' | 'per_tick' | 'ticks';

// Optional configuration for registering a stat definition via defineStat.
interface StatSpec {
  readonly curve?: CurveSpec;
  readonly min?: number;
  readonly max?: number;
  readonly quantize?: StatQuantize;
  readonly lowerIsBetter?: boolean;
  readonly displayUnit?: StatDisplayUnit;
}

// Registered immutable stat definition with curve, clamp bounds, and display metadata.
export interface StatDef {
  readonly kind: 'stat';
  readonly index: number;
  readonly id: string;
  readonly curve: CurveSpec;
  readonly min: number | undefined;
  readonly max: number | undefined;
  readonly quantize: StatQuantize;
  readonly lowerIsBetter: boolean;
  readonly displayUnit: StatDisplayUnit;
}

// Input shape for faction-level modifiers from MatchSetup or modifier domain writers.
export interface FactionModifierInput {
  readonly stat: string;
  readonly op: ModifierOp;
  readonly value: number;
  readonly source: string;
  readonly tags?: readonly string[] | undefined;
  readonly visibility?: 'all' | 'faction' | undefined;
}

// Canonicalized faction-level modifier entry stored per domain and exposed in snapshots.
export interface FactionModifierEntry {
  readonly domain: string;
  readonly stat: string;
  readonly op: ModifierOp;
  readonly value: number;
  readonly source: string;
  readonly tags: readonly string[];
  readonly visibility: 'all' | 'faction';
}

// Observer-filtered faction modifier snapshot channel payload.
export interface FactionModifiersSnapshot {
  readonly epoch: number;
  readonly byFaction: Readonly<Record<number, readonly FactionModifierEntry[]>>;
}

// Observer-scoped faction unlock snapshot channel payload.
export interface FactionUnlocksSnapshot {
  readonly epoch: number;
  readonly unlocks: readonly string[];
}

// Built-in kernel snapshot channel carrying active faction modifiers visible to the observer.
export const FactionModifiersChannel = defineSnapshotChannel<FactionModifiersSnapshot>(
  'frontline_td:kernel.faction_modifiers',
);

// Built-in kernel snapshot channel carrying unlocked content ids for the observer faction.
export const FactionUnlocksChannel = defineSnapshotChannel<FactionUnlocksSnapshot>(
  'frontline_td:kernel.faction_unlocks',
);

const STAT_REGISTRY = new Map<string, StatDef>();
let nextStatIndex = 0;
const DEFAULT_STAT_CURVE: CurveSpec = { kind: 'linear', mode: 'mul' };
const EMPTY_MULT_BP: readonly number[] = [];
const MAX_SAFE_MUL_NUM = Number.MAX_SAFE_INTEGER - BASIS_POINTS_ONE;
const MAX_SAFE_INT_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const FRAC_SCALE = 9_007_199_254_740_992n;
const FRAC_SCALE_NUM = 9_007_199_254_740_992;

function sameCurve(a: CurveSpec, b: CurveSpec): boolean {
  if (a.kind !== b.kind || (a.mode ?? 'mul') !== (b.mode ?? 'mul')) {
    return false;
  }
  switch (a.kind) {
    case 'linear':
      return (a.scaleBp ?? BASIS_POINTS_ONE) === ((b as typeof a).scaleBp ?? BASIS_POINTS_ONE);
    case 'hyperbolic':
      return a.capBp === (b as typeof a).capBp && a.halfAtBp === (b as typeof a).halfAtBp;
    case 'log':
      return (
        a.scaleBp === (b as typeof a).scaleBp &&
        (a.pivotBp ?? BASIS_POINTS_ONE) === ((b as typeof a).pivotBp ?? BASIS_POINTS_ONE)
      );
    case 'sigmoid':
    case 'tanh':
      return a.maxGainBp === (b as typeof a).maxGainBp && a.slopeBp === (b as typeof a).slopeBp;
  }
}

// Register a stat definition; idempotent on identical normalized spec, throws on conflict.
export function defineStat(id: string, spec?: StatSpec): StatDef {
  if (parseContentId(id) === null) {
    throw new Error(`invalid stat id '${id}'`);
  }
  const curve = spec?.curve ?? DEFAULT_STAT_CURVE;
  validateCurveSpec(curve);
  const min = spec?.min;
  const max = spec?.max;
  if (min !== undefined && !Number.isFinite(min)) {
    throw new RangeError(`stat '${id}' has non-finite min (${min})`);
  }
  if (max !== undefined && !Number.isFinite(max)) {
    throw new RangeError(`stat '${id}' has non-finite max (${max})`);
  }
  if (min !== undefined && max !== undefined && min > max) {
    throw new RangeError(`stat '${id}' has min (${min}) > max (${max})`);
  }
  const quantize = spec?.quantize ?? 'none';
  const lowerIsBetter = spec?.lowerIsBetter ?? false;
  const displayUnit = spec?.displayUnit ?? 'raw';
  const existing = STAT_REGISTRY.get(id);
  if (existing !== undefined) {
    if (
      sameCurve(existing.curve, curve) &&
      existing.min === min &&
      existing.max === max &&
      existing.quantize === quantize &&
      existing.lowerIsBetter === lowerIsBetter &&
      existing.displayUnit === displayUnit
    ) {
      return existing;
    }
    throw new Error(`duplicate stat id '${id}' with conflicting spec`);
  }
  const def: StatDef = {
    kind: 'stat',
    index: nextStatIndex++,
    id,
    curve,
    min,
    max,
    quantize,
    lowerIsBetter,
    displayUnit,
  };
  STAT_REGISTRY.set(id, def);
  return def;
}

// Look up a registered stat definition by id.
export function getStatDef(id: string): StatDef | undefined {
  return STAT_REGISTRY.get(id);
}

// Return all registered stat definitions sorted ascending by id.
export function allStatDefs(): readonly StatDef[] {
  return [...STAT_REGISTRY.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

export function clampFinite(value: number): number {
  if (Number.isFinite(value)) return value === 0 ? 0 : value;
  if (Number.isNaN(value)) return 0;
  return value > 0 ? Number.MAX_VALUE : -Number.MAX_VALUE;
}

function clampBigToSafeInt(v: bigint): number {
  if (v > MAX_SAFE_INT_BIG) return Number.MAX_SAFE_INTEGER;
  if (v < -MAX_SAFE_INT_BIG) return -Number.MAX_SAFE_INTEGER;
  return Number(v);
}

function quantizeNumber(value: number, quantize: StatQuantize): number {
  switch (quantize) {
    case 'none':
      return normalizeZero(value);
    case 'floor':
      return normalizeZero(Math.floor(value));
    case 'round':
      return normalizeZero(Math.round(value));
    case 'ceil':
      return normalizeZero(Math.ceil(value));
  }
}

function clampAndQuantizeFloat(value: number, stat: StatDef): number {
  let clamped = clampFinite(value);
  if (stat.min !== undefined && clamped < stat.min) clamped = stat.min;
  if (stat.max !== undefined && clamped > stat.max) clamped = stat.max;
  return stat.quantize === 'none'
    ? clamped === 0
      ? 0
      : clamped
    : clampFinite(quantizeNumber(clamped, stat.quantize));
}

function finalizeSafeMul(totalNum: number, stat: StatDef): number {
  const q = Math.floor(totalNum / BASIS_POINTS_ONE);
  const rem = totalNum - q * BASIS_POINTS_ONE;
  const floatVal = rem === 0 ? q : q + rem / BASIS_POINTS_ONE;

  if (stat.min !== undefined) {
    if (Number.isSafeInteger(stat.min)) {
      if (q < stat.min) {
        return quantizeNumber(stat.min, stat.quantize);
      }
    } else if (floatVal < stat.min) {
      return quantizeNumber(stat.min, stat.quantize);
    }
  }
  if (stat.max !== undefined) {
    if (Number.isSafeInteger(stat.max)) {
      if (q > stat.max || (q === stat.max && rem > 0)) {
        return quantizeNumber(stat.max, stat.quantize);
      }
    } else if (floatVal > stat.max) {
      return quantizeNumber(stat.max, stat.quantize);
    }
  }

  switch (stat.quantize) {
    case 'none':
      return normalizeZero(floatVal);
    case 'floor':
      return normalizeZero(q);
    case 'ceil':
      return normalizeZero(rem === 0 ? q : q + 1);
    case 'round':
      return normalizeZero(2 * rem >= BASIS_POINTS_ONE ? q + 1 : q);
  }
}

function finalizeRational(totalNum: bigint, totalDen: bigint, stat: StatDef): number {
  const q = floorDivBig(totalNum, totalDen);
  const rem = totalNum - q * totalDen;
  let floatVal: number;
  if (rem === 0n) {
    floatVal = Number(q);
  } else if (q === 0n || q === -1n) {
    const direct = Number(totalNum) / Number(totalDen);
    if (Number.isFinite(direct) && direct !== 0) {
      floatVal = direct;
    } else {
      const absNum = totalNum < 0n ? -totalNum : totalNum;
      const shift = BigInt(Math.max(0, totalDen.toString(2).length - 53));
      const sDen = Number(totalDen >> shift);
      const ratio = sDen > 0 ? Number(absNum >> shift) / sDen : 0;
      floatVal = Number.isFinite(ratio) ? (totalNum < 0n ? -ratio : ratio) : 0;
    }
  } else {
    const fracScaled = (rem * FRAC_SCALE * 2n + totalDen) / (2n * totalDen);
    floatVal = Number(q) + Number(fracScaled) / FRAC_SCALE_NUM;
  }
  if (!Number.isFinite(floatVal)) {
    floatVal = totalNum >= 0n ? Number.MAX_VALUE : -Number.MAX_VALUE;
  }

  if (stat.min !== undefined) {
    if (Number.isSafeInteger(stat.min)) {
      if (totalNum < BigInt(stat.min) * totalDen) {
        return quantizeNumber(stat.min, stat.quantize);
      }
    } else if (floatVal < stat.min) {
      return quantizeNumber(stat.min, stat.quantize);
    }
  }
  if (stat.max !== undefined) {
    if (Number.isSafeInteger(stat.max)) {
      if (totalNum > BigInt(stat.max) * totalDen) {
        return quantizeNumber(stat.max, stat.quantize);
      }
    } else if (floatVal > stat.max) {
      return quantizeNumber(stat.max, stat.quantize);
    }
  }

  switch (stat.quantize) {
    case 'none':
      return normalizeZero(floatVal);
    case 'floor':
      return clampFinite(Number(q));
    case 'ceil':
      return clampFinite(rem === 0n ? Number(q) : Number(q + 1n));
    case 'round':
      return clampFinite(2n * rem >= totalDen ? Number(q + 1n) : Number(q));
  }
}

// Evaluate a stat through the 4-stage pipeline: add -> curve(rateBp) -> BigInt mult_bp -> clamp/quantize.
export function evaluateStat(
  stat: StatDef,
  base: number,
  add: number,
  rateBp: number,
  multBpList: readonly number[],
): number {
  const safeBase = Number.isFinite(base) ? base : 0;
  const safeAdd = Number.isFinite(add) ? add : 0;
  const safeRateBp = Number.isFinite(rateBp) ? rateBp : 0;
  if (safeAdd === 0 && safeRateBp === 0 && multBpList.length === 0) {
    const val =
      (stat.curve.mode ?? 'mul') === 'mul' && !Number.isSafeInteger(safeBase)
        ? (safeBase * BASIS_POINTS_ONE) / BASIS_POINTS_ONE
        : safeBase;
    return clampAndQuantizeFloat(val, stat);
  }

  // Stage 1: additive base offset.
  const basePlusAdd = clampFinite(safeBase + safeAdd);

  // Stage 2: single stat-owned response curve on rateBp.
  const mode = stat.curve.mode ?? 'mul';
  const mulBp = mode === 'mul' ? evaluateCurveMulBp(stat.curve, safeRateBp) : 0;

  // Stage 3: order-independent commutative BigInt product of (1 + m / 10000).
  let num = 1n;
  let den = 1n;
  for (const m of multBpList) {
    if (!Number.isFinite(m)) continue;
    const truncated = Math.trunc(m);
    if (truncated === 0) continue;
    const factor = BASIS_POINTS_ONE + truncated;
    if (factor <= 0) return clampAndQuantizeFloat(0, stat);
    num *= BigInt(factor);
    den *= BigInt(BASIS_POINTS_ONE);
  }

  if (den === 1n && mode === 'mul' && Number.isSafeInteger(basePlusAdd)) {
    const totalNum = basePlusAdd * mulBp;
    if (Number.isSafeInteger(mulBp) && Math.abs(totalNum) <= MAX_SAFE_MUL_NUM) {
      return finalizeSafeMul(totalNum, stat);
    }
    return finalizeRational(BigInt(basePlusAdd) * BigInt(mulBp), BigInt(BASIS_POINTS_ONE), stat);
  }
  if (den > 1n && mode === 'mul' && Number.isSafeInteger(basePlusAdd)) {
    return finalizeRational(
      BigInt(basePlusAdd) * BigInt(mulBp) * num,
      BigInt(BASIS_POINTS_ONE) * den,
      stat,
    );
  }

  const curved =
    mode === 'offset'
      ? clampFinite(basePlusAdd + evaluateCurveOffset(stat.curve, safeRateBp))
      : clampFinite((basePlusAdd * mulBp) / BASIS_POINTS_ONE);
  if (den === 1n) {
    return clampAndQuantizeFloat(curved, stat);
  }
  if (Number.isSafeInteger(curved)) {
    return finalizeRational(BigInt(curved) * num, den, stat);
  }
  const absCurved = Math.abs(curved);
  const scale = absCurved <= 9_000_000 ? 1_000_000_000 : absCurved <= 9_000_000_000 ? 1_000_000 : 1;
  return finalizeRational(BigInt(Math.round(curved * scale)) * num, BigInt(scale) * den, stat);
}

// Check whether subjectTags satisfies all requiredTags (empty requiredTags always matches).
export function matchesSubjectTags(
  requiredTags: readonly string[] | undefined,
  subjectTags: readonly string[] | undefined,
): boolean {
  if (requiredTags === undefined || requiredTags.length === 0) {
    return true;
  }
  if (subjectTags === undefined || subjectTags.length === 0) {
    return false;
  }
  for (const tag of requiredTags) {
    if (!subjectTags.includes(tag)) {
      return false;
    }
  }
  return true;
}

// Evaluate a faction's stat from a snapshot's FactionModifiersChannel, matching optional subjectTags.
export function snapshotFactionStat(
  snapshot: Snapshot | null | undefined,
  faction: number,
  stat: StatDef,
  base: number,
  subjectTags?: readonly string[],
): number {
  const data = readChannel(snapshot, FactionModifiersChannel);
  const entries = data?.byFaction[faction];
  if (entries === undefined || entries.length === 0) {
    return evaluateStat(stat, base, 0, 0, EMPTY_MULT_BP);
  }
  let addBig = 0n;
  let rateBig = 0n;
  const multBp: number[] = [];
  for (const entry of entries) {
    if (entry.stat !== stat.id) {
      continue;
    }
    if (!matchesSubjectTags(entry.tags, subjectTags)) {
      continue;
    }
    const val = Number.isFinite(entry.value) ? Math.trunc(entry.value) : 0;
    switch (entry.op) {
      case 'add':
        addBig += BigInt(val);
        break;
      case 'rate_bp':
        rateBig += BigInt(val);
        break;
      case 'mult_bp':
        multBp.push(val);
        break;
    }
  }
  return evaluateStat(stat, base, clampBigToSafeInt(addBig), clampBigToSafeInt(rateBig), multBp);
}

// Check whether content gated by requiresUnlock is unlocked in the snapshot's FactionUnlocksChannel.
export function isContentUnlocked(
  snapshot: Snapshot | null | undefined,
  requiresUnlock: string | undefined,
): boolean {
  if (requiresUnlock === undefined) {
    return true;
  }
  const data = readChannel(snapshot, FactionUnlocksChannel);
  if (data === null) {
    return false;
  }
  return data.unlocks.includes(requiresUnlock);
}
