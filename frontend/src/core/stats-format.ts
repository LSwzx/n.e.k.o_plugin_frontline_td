import { evaluateCurveMulBp, evaluateCurveOffset } from './curves';
import { BASIS_POINTS_ONE } from './int';
import { clampFinite, type ModifierOp, type StatDef } from './stats';

const MAX_DISPLAY_MULT_BP = 1_000_000_000;

function formatRateBp(bp: number): string {
  if (!Number.isFinite(bp) || bp === 0) {
    return '+0%';
  }
  const sign = bp > 0 ? '+' : '-';
  const absTenths = Math.round(Math.abs(bp) / 10);
  if (absTenths === 0) {
    const twoDecimals = (Math.abs(bp) / 100).toFixed(2);
    return twoDecimals === '0.00' ? `${sign}${Math.abs(bp)}bp` : `${sign}${twoDecimals}%`;
  }
  const tenths = absTenths / 10;
  const numStr = Number.isInteger(tenths) ? String(tenths) : tenths.toFixed(1);
  return `${sign}${numStr}%`;
}

function formatSignedTrimmed(n: number): string {
  if (!Number.isFinite(n) || n === 0) {
    return '+0';
  }
  const sign = n > 0 ? '+' : '-';
  const rounded = Number(Math.abs(n).toFixed(2));
  if (rounded === 0) {
    return '+0';
  }
  return `${sign}${rounded}`;
}

function formatEffectiveMultBp(effBp: number): string {
  if (!Number.isFinite(effBp) || effBp <= 0) {
    return '×0%';
  }
  if (effBp < 10) {
    return `×${Number((effBp / 100).toFixed(2))}%`;
  }
  if (effBp < 50) {
    return `×${Number((effBp / 100).toFixed(1))}%`;
  }
  return `×${Math.round(effBp / 100)}%`;
}

// Format a single modifier contribution according to its op and the stat's displayUnit.
export function formatModifierValue(
  statDef: StatDef | undefined,
  op: ModifierOp,
  value: number,
): string {
  const v = Number.isFinite(value) ? value : 0;
  switch (op) {
    case 'rate_bp':
      return formatRateBp(v);
    case 'mult_bp': {
      const bp = Math.min(MAX_DISPLAY_MULT_BP, Math.max(0, BASIS_POINTS_ONE + Math.trunc(v)));
      return formatEffectiveMultBp(bp);
    }
    case 'add': {
      const unit = statDef?.displayUnit ?? 'raw';
      switch (unit) {
        case 'raw':
          return formatSignedTrimmed(v);
        case 'milli':
          return formatSignedTrimmed(v / 1000);
        case 'bp':
          return formatRateBp(v);
        case 'per_tick':
          return formatSignedTrimmed(clampFinite(v * 20));
        case 'ticks':
          return `${formatSignedTrimmed(v / 20)}s`;
      }
    }
  }
}

function computeEffectiveMultBp(curveMulBp: number, multBps: readonly number[]): number {
  const safeCurve = Number.isFinite(curveMulBp)
    ? Math.max(0, Math.trunc(curveMulBp))
    : BASIS_POINTS_ONE;
  let num = BigInt(safeCurve);
  let den = 1n;
  for (const m of multBps) {
    if (!Number.isFinite(m)) {
      continue;
    }
    const factor = BASIS_POINTS_ONE + Math.trunc(m);
    if (factor <= 0) {
      return 0;
    }
    num *= BigInt(factor);
    den *= BigInt(BASIS_POINTS_ONE);
  }
  const rounded = (num * 2n + den) / (2n * den);
  if (rounded >= BigInt(MAX_DISPLAY_MULT_BP)) {
    return MAX_DISPLAY_MULT_BP;
  }
  return Math.max(0, Number(rounded));
}

// Summarize a stat's grouped modifiers across the 3-stage pipeline and net direction.
export function summarizeStatModifiers(
  statDef: StatDef | undefined,
  entries: readonly { readonly op: ModifierOp; readonly value: number }[],
): { text: string; beneficial: -1 | 0 | 1 } {
  let addSum = 0;
  let rateBpSum = 0;
  const multBps: number[] = [];
  for (const e of entries) {
    const v = Number.isFinite(e.value) ? e.value : 0;
    if (e.op === 'add') {
      addSum = clampFinite(addSum + v);
    } else if (e.op === 'rate_bp') {
      rateBpSum = clampFinite(rateBpSum + v);
    } else {
      multBps.push(v);
    }
  }
  const curve = statDef?.curve;
  const mode = curve?.mode ?? 'mul';
  const lowerIsBetter = statDef?.lowerIsBetter ?? false;
  const signDir = (delta: number): -1 | 0 | 1 => {
    if (delta === 0) {
      return 0;
    }
    return delta > 0 !== lowerIsBetter ? 1 : -1;
  };
  const combineNet = (addDelta: number, effBp: number, hasMul: boolean): -1 | 0 | 1 => {
    if (!hasMul) {
      return signDir(addDelta);
    }
    if (addDelta === 0) {
      return signDir(effBp - BASIS_POINTS_ONE);
    }
    const addSign = signDir(addDelta);
    const mulSign = signDir(effBp - BASIS_POINTS_ONE);
    return addSign === mulSign ? addSign : mulSign === 0 ? addSign : 0;
  };
  const parts: string[] = [];

  if (mode === 'offset') {
    const totalAdd = clampFinite(addSum + evaluateCurveOffset(curve, rateBpSum));
    if (totalAdd !== 0 || multBps.length === 0) {
      parts.push(formatModifierValue(statDef, 'add', totalAdd));
    }
    const effBp = computeEffectiveMultBp(BASIS_POINTS_ONE, multBps);
    if (multBps.length > 0) {
      parts.push(formatEffectiveMultBp(effBp));
    }
    return { text: parts.join(' '), beneficial: combineNet(totalAdd, effBp, multBps.length > 0) };
  }

  const curveMulBp = evaluateCurveMulBp(curve, rateBpSum);
  const hasMul = rateBpSum !== 0 || multBps.length > 0;
  if (addSum !== 0) {
    parts.push(formatModifierValue(statDef, 'add', addSum));
  }
  const effBp = computeEffectiveMultBp(curveMulBp, multBps);
  if (hasMul || addSum === 0) {
    parts.push(formatEffectiveMultBp(effBp));
  }
  return { text: parts.join(' '), beneficial: combineNet(addSum, effBp, hasMul) };
}
