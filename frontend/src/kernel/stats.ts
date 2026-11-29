// Stat & modifier pipeline (ADR 0013 / 0067): StatDef lives in core so UI and
// sim share one registry; entity-level modifiers are components ({value: i32})
// registered under a stat, while faction-level modifiers live in kernel domains.
import type { ModifierOp, StatDef } from '../core/index';
import { allStatDefs, defineStat, evaluateStat, getStatDef } from '../core/index';
import { defineComponent } from './components';
import type { ComponentRef } from './components';

export { allStatDefs, defineStat, evaluateStat, getStatDef };
export type { ModifierOp };

// Kernel alias for a registered stat definition (ADR 0067).
export type StatRef = StatDef;

// A ModifierRef IS a ComponentRef with fields {value: 'i32'}; the stat/op
// metadata rides on the same object so COMPONENT_REGISTRY stays the single
// source of truth for save/restore.
export interface ModifierRef extends ComponentRef<{ value: 'i32' }> {
  readonly stat: StatRef;
  readonly op: ModifierOp;
}

// One active modifier's contribution to an entity, for ctx.modifiersOf.
export interface ModifierSource {
  stat: string;
  source: string;
  op: ModifierOp;
  value: number;
  scope?: 'entity' | 'faction';
}

// Per stat, sources sorted by source id for deterministic iteration.
const MODIFIERS_BY_STAT = new Map<string, ModifierRef[]>();
const MODIFIERS_BY_STAT_INDEX: (ModifierRef[] | undefined)[] = [];
const MODIFIER_REGISTRY = new Map<string, ModifierRef>();
const EMPTY_SOURCES: readonly ModifierRef[] = [];

// Registers an entity-level modifier component ({ value: 'i32' }) under a stat and op.
export function defineModifier(id: string, stat: StatRef, op: ModifierOp): ModifierRef {
  const existing = MODIFIER_REGISTRY.get(id);
  if (existing !== undefined) {
    if (existing.stat !== stat || existing.op !== op) {
      throw new Error(`modifier '${id}' already defined for a different stat or op`);
    }
    return existing;
  }
  const ref = defineComponent(id, { value: 'i32' });
  const modifier = Object.assign(ref, { stat, op });
  MODIFIER_REGISTRY.set(id, modifier);
  const sources = MODIFIERS_BY_STAT.get(stat.id) ?? [];
  const insertAt = sources.findIndex((source) => source.id > id);
  if (insertAt === -1) {
    sources.push(modifier);
  } else {
    sources.splice(insertAt, 0, modifier);
  }
  MODIFIERS_BY_STAT.set(stat.id, sources);
  MODIFIERS_BY_STAT_INDEX[stat.index] = sources;
  return modifier;
}

// The stat's modifier refs in ascending source-id order (deterministic).
export function statSources(stat: StatRef): readonly ModifierRef[] {
  return MODIFIERS_BY_STAT_INDEX[stat.index] ?? EMPTY_SOURCES;
}

// All modifiers, sorted by (stat id, source id) — the modifiersOf order.
export function allModifierSources(): readonly ModifierRef[] {
  const out: ModifierRef[] = [];
  for (const statId of [...MODIFIERS_BY_STAT.keys()].sort()) {
    out.push(...(MODIFIERS_BY_STAT.get(statId) ?? []));
  }
  return out;
}

// Kernel-internal type guard checking whether a ComponentRef is a registered ModifierRef.
export function isModifierRef(ref: ComponentRef): ref is ModifierRef {
  return MODIFIER_REGISTRY.get(ref.id) === ref;
}
