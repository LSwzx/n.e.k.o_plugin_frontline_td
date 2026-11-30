import { hasComponent } from 'bitecs';
import type { World } from 'bitecs';
import type {
  EntityId,
  FactionId,
  FactionModifierEntry,
  FactionModifierInput,
  FactionModifiersSnapshot,
  FactionUnlocksSnapshot,
} from '../core/index';
import { getStatDef, matchesSubjectTags, parseContentId } from '../core/index';
import type { ComponentRef, ComponentStorage } from './components';
import { Faction, SubjectTags } from './contracts';
import {
  allModifierSources,
  evaluateStat,
  isModifierRef,
  statSources,
  type ModifierSource,
  type StatRef,
} from './stats';
import type { ModifierDomainWriter, SystemContext, UnlockDomainWriter } from './types';

interface StatBucket {
  add: number;
  rateBp: number;
  multBp: number[];
}

export interface DomainInternals {
  world: World;
  entityIndex: { sparse: number[]; dense: number[]; aliveCount: number; maxId: number };
  factionList: FactionId[];
  componentDefs: Map<string, ComponentRef>;
  storages: Map<ComponentRef, ComponentStorage>;
  cancelledSpawns: Set<number>;
  omniscientFactions: Set<FactionId>;
  modifierEpoch: number;
  unlockEpoch: number;
  tagSets: string[][];
  tagSetMap: Map<string, number>;
  modifierDomains: Map<string, Map<number, FactionModifierEntry[]>>;
  unlockDomains: Map<string, Map<number, string[]>>;
  statBucketCache: Map<number, StatBucket>;
  activeDomainStatMask: number[];
  hasAnyDomainModifiers: boolean;
  activeEntityModCounts: number[];
  scratchMultBp: number[];
  statBindings: Map<string, ((ctx: SystemContext, id: EntityId) => boolean)[]>;
  factionModifiersSnapshotCache: Map<
    number,
    { checkedEpoch: number; observerEpoch: number; value: FactionModifiersSnapshot }
  >;
  factionUnlocksSnapshotCache: Map<
    number,
    { checkedEpoch: number; observerEpoch: number; value: FactionUnlocksSnapshot }
  >;
}

const EMPTY_NUMBERS: readonly number[] = [];
const STAT_BASIS_POINTS_ONE = 10000;
const MAX_SAFE_INT_BIG = BigInt(Number.MAX_SAFE_INTEGER);

function compareCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareModifierEntry(a: FactionModifierEntry, b: FactionModifierEntry): number {
  return (
    compareCodeUnit(a.stat, b.stat) ||
    compareCodeUnit(a.source, b.source) ||
    compareCodeUnit(a.op, b.op) ||
    (a.value < b.value ? -1 : a.value > b.value ? 1 : 0) ||
    compareCodeUnit(a.visibility, b.visibility) ||
    compareCodeUnit(a.tags.join('\0'), b.tags.join('\0'))
  );
}

export function isAliveEntity(i: DomainInternals, id: number): boolean {
  const index = i.entityIndex;
  const denseIndex = index.sparse[id];
  return (
    denseIndex !== undefined &&
    denseIndex < index.aliveCount &&
    index.dense[denseIndex] === id &&
    !i.cancelledSpawns.has(id)
  );
}

function clampBigToSafeInt(v: bigint): number {
  if (v > MAX_SAFE_INT_BIG) return Number.MAX_SAFE_INTEGER;
  if (v < -MAX_SAFE_INT_BIG) return -Number.MAX_SAFE_INTEGER;
  return Number(v);
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, k) => v === b[k]);
}

function modifierEntriesEqual(
  a: readonly FactionModifierEntry[],
  b: readonly FactionModifierEntry[],
): boolean {
  return (
    a.length === b.length &&
    a.every((l, k) => {
      const r = b[k];
      return (
        r !== undefined &&
        l.domain === r.domain &&
        l.stat === r.stat &&
        l.op === r.op &&
        l.value === r.value &&
        l.source === r.source &&
        l.visibility === r.visibility &&
        stringArraysEqual(l.tags, r.tags)
      );
    })
  );
}

function canonicalizeTags(tags: readonly string[] | undefined): string[] {
  if (tags === undefined || tags.length === 0) return [];
  for (const tag of tags) {
    if (parseContentId(tag) === null) throw new Error(`invalid tag id '${tag}'`);
  }
  return [...new Set(tags)].sort();
}

export function canonicalizeModifierEntries(
  domain: string,
  entries: readonly FactionModifierInput[],
): FactionModifierEntry[] {
  const out: FactionModifierEntry[] = [];
  for (const entry of entries) {
    if (parseContentId(entry.stat) === null) throw new Error(`invalid stat id '${entry.stat}'`);
    if (getStatDef(entry.stat) === undefined) throw new Error(`unknown stat '${entry.stat}'`);
    if (parseContentId(entry.source) === null) {
      throw new Error(`invalid modifier source id '${entry.source}'`);
    }
    if (!Number.isSafeInteger(entry.value)) {
      throw new RangeError(`modifier value must be a safe integer, got ${entry.value}`);
    }
    out.push({
      domain,
      stat: entry.stat,
      op: entry.op,
      value: entry.value,
      source: entry.source,
      tags: canonicalizeTags(entry.tags),
      visibility: entry.visibility ?? 'all',
    });
  }
  return out.sort(compareModifierEntry);
}

export function canonicalizeUnlocks(unlockedIds: readonly string[]): string[] {
  for (const id of unlockedIds) {
    if (parseContentId(id) === null) throw new Error(`invalid unlock id '${id}'`);
  }
  return [...new Set(unlockedIds)].sort();
}

export function rebuildActiveDomainStatMask(i: DomainInternals): void {
  let hasAny = false;
  const mask: number[] = [];
  for (const domainMap of i.modifierDomains.values()) {
    for (const entries of domainMap.values()) {
      if (entries.length === 0) continue;
      hasAny = true;
      for (const entry of entries) {
        const def = getStatDef(entry.stat);
        if (def !== undefined) mask[def.index] = 1;
      }
    }
  }
  for (let k = 0; k < mask.length; k++) mask[k] ??= 0;
  i.hasAnyDomainModifiers = hasAny;
  i.activeDomainStatMask = mask;
}

export function rebuildActiveEntityModCounts(i: DomainInternals): void {
  i.activeEntityModCounts = [];
  const modRefs = [...i.componentDefs.values()].filter(isModifierRef);
  if (modRefs.length === 0) return;
  const index = i.entityIndex;
  for (let slot = 0; slot < index.aliveCount; slot++) {
    const id = index.dense[slot];
    if (id === undefined || i.cancelledSpawns.has(id)) continue;
    for (const ref of modRefs) {
      if (hasComponent(i.world, id, ref)) {
        i.activeEntityModCounts[ref.stat.index] =
          (i.activeEntityModCounts[ref.stat.index] ?? 0) + 1;
      }
    }
  }
}

export function internTags(i: DomainInternals, tags: readonly string[]): number {
  const canonical = canonicalizeTags(tags);
  if (canonical.length === 0) return 0;
  const key = canonical.join('\0');
  const existing = i.tagSetMap.get(key);
  if (existing !== undefined) return existing;
  const id = i.tagSets.length;
  if (id >= 65536) throw new RangeError('tag set table capacity exceeded (u16 max 65535)');
  i.tagSets.push(canonical);
  i.tagSetMap.set(key, id);
  return id;
}

export function tagsOf(i: DomainInternals, id: EntityId): readonly string[] {
  const storage = i.storages.get(SubjectTags);
  if (storage === undefined || !hasComponent(i.world, id, SubjectTags)) return i.tagSets[0] ?? [];
  const tagSetId = storage.fields['id']?.[id] ?? 0;
  return i.tagSets[tagSetId] ?? i.tagSets[0] ?? [];
}

function setDomainFactionEntries<T>(
  domains: Map<string, Map<number, T[]>>,
  domainId: string,
  faction: number,
  next: T[],
  equal: (a: readonly T[], b: readonly T[]) => boolean,
): boolean {
  let domainMap = domains.get(domainId);
  const existing = domainMap?.get(faction);
  if (next.length === 0) {
    if (existing === undefined) return false;
    domainMap?.delete(faction);
    if (domainMap !== undefined && domainMap.size === 0) domains.delete(domainId);
    return existing.length > 0;
  }
  if (existing !== undefined && equal(existing, next)) return false;
  if (domainMap === undefined) {
    domainMap = new Map();
    domains.set(domainId, domainMap);
  }
  domainMap.set(faction, next);
  return true;
}

function invalidateModifierCaches(i: DomainInternals): void {
  if (i.modifierEpoch >= 0xfffffffe) {
    throw new RangeError('modifierEpoch overflow (max 0xfffffffe)');
  }
  i.modifierEpoch += 1;
  i.statBucketCache.clear();
  rebuildActiveDomainStatMask(i);
}

export function setModifierDomain(
  i: DomainInternals,
  writer: ModifierDomainWriter,
  faction: FactionId,
  entries: readonly FactionModifierInput[],
): void {
  const canonical = canonicalizeModifierEntries(writer.id, entries);
  if (
    setDomainFactionEntries(i.modifierDomains, writer.id, faction, canonical, modifierEntriesEqual)
  ) {
    invalidateModifierCaches(i);
  }
}

export function clearModifierDomain(
  i: DomainInternals,
  writer: ModifierDomainWriter,
  faction?: FactionId,
): void {
  const domainMap = i.modifierDomains.get(writer.id);
  if (domainMap === undefined) return;
  if (faction !== undefined) {
    const existing = domainMap.get(faction);
    if (existing === undefined) return;
    domainMap.delete(faction);
    if (domainMap.size === 0) i.modifierDomains.delete(writer.id);
    if (existing.length === 0) return;
  } else {
    const hadEntries = [...domainMap.values()].some((entries) => entries.length > 0);
    i.modifierDomains.delete(writer.id);
    if (!hadEntries) return;
  }
  invalidateModifierCaches(i);
}

export function setUnlockDomain(
  i: DomainInternals,
  writer: UnlockDomainWriter,
  faction: FactionId,
  unlockedIds: readonly string[],
): void {
  const canonical = canonicalizeUnlocks(unlockedIds);
  if (setDomainFactionEntries(i.unlockDomains, writer.id, faction, canonical, stringArraysEqual)) {
    i.unlockEpoch += 1;
  }
}

export function isUnlocked(
  i: DomainInternals,
  faction: FactionId,
  unlockId: string | undefined,
): boolean {
  if (unlockId === undefined) return true;
  return [...i.unlockDomains.values()].some((m) => m.get(faction)?.includes(unlockId) ?? false);
}

function computeStatBucket(
  i: DomainInternals,
  faction: number,
  statId: string,
  subjectTags: readonly string[],
): StatBucket {
  let addBig = 0n;
  let rateBig = 0n;
  const multBp: number[] = [];
  for (const domainMap of i.modifierDomains.values()) {
    const entries = domainMap.get(faction);
    if (entries === undefined) continue;
    for (const entry of entries) {
      if (entry.stat !== statId || !matchesSubjectTags(entry.tags, subjectTags)) continue;
      if (entry.op === 'add') addBig += BigInt(entry.value);
      else if (entry.op === 'rate_bp') rateBig += BigInt(entry.value);
      else multBp.push(entry.value);
    }
  }
  return {
    add: clampBigToSafeInt(addBig),
    rateBp: clampBigToSafeInt(rateBig),
    multBp,
  };
}

function getStatBucket(
  i: DomainInternals,
  faction: number,
  stat: StatRef,
  rawId: number,
  subjectTags: readonly string[],
): StatBucket {
  if (faction >>> 0 >= 65536) return computeStatBucket(i, faction, stat.id, subjectTags);
  const tagSetId = rawId >= 0 && rawId < i.tagSets.length ? rawId : 0;
  const key = (stat.index * 65536 + tagSetId) * 65536 + faction;
  const cached = i.statBucketCache.get(key);
  if (cached !== undefined) return cached;
  const bucket = computeStatBucket(i, faction, stat.id, subjectTags);
  i.statBucketCache.set(key, bucket);
  return bucket;
}

function getEntityFactionAndTags(
  i: DomainInternals,
  id: EntityId,
): { faction: number; tagSetId: number; subjectTags: readonly string[] } | null {
  const factionStorage = i.storages.get(Faction);
  if (factionStorage === undefined || !hasComponent(i.world, id, Faction)) return null;
  const faction = factionStorage.fields['id']?.[id] ?? -1;
  if (faction < 0) return null;
  const tagStorage = i.storages.get(SubjectTags);
  const tagSetId =
    tagStorage !== undefined && hasComponent(i.world, id, SubjectTags)
      ? (tagStorage.fields['id']?.[id] ?? 0)
      : 0;
  return { faction, tagSetId, subjectTags: i.tagSets[tagSetId] ?? i.tagSets[0] ?? [] };
}

export function evalFactionStat(
  i: DomainInternals,
  faction: FactionId,
  stat: StatRef,
  base: number,
  tags?: readonly string[],
): number {
  const canonical = canonicalizeTags(tags);
  if (canonical.length === 0) {
    const bucket = getStatBucket(i, faction, stat, 0, i.tagSets[0] ?? []);
    return evaluateStat(stat, base, bucket.add, bucket.rateBp, bucket.multBp);
  }
  const tagSetId = i.tagSetMap.get(canonical.join('\0'));
  const bucket =
    tagSetId !== undefined
      ? getStatBucket(i, faction, stat, tagSetId, i.tagSets[tagSetId] ?? canonical)
      : computeStatBucket(i, faction, stat.id, canonical);
  return evaluateStat(stat, base, bucket.add, bucket.rateBp, bucket.multBp);
}

export function evalEntityStat(
  i: DomainInternals,
  stat: StatRef,
  id: EntityId,
  base: number,
): number {
  let addBig = 0n;
  let rateBig = 0n;
  let bucketMultBp: readonly number[] = EMPTY_NUMBERS;
  if (i.hasAnyDomainModifiers && i.activeDomainStatMask[stat.index] === 1) {
    const meta = getEntityFactionAndTags(i, id);
    if (meta !== null) {
      const bucket = getStatBucket(i, meta.faction, stat, meta.tagSetId, meta.subjectTags);
      addBig = BigInt(bucket.add);
      rateBig = BigInt(bucket.rateBp);
      if (bucket.multBp.length > 0) bucketMultBp = bucket.multBp;
    }
  }
  let multBp: readonly number[] = bucketMultBp;
  if ((i.activeEntityModCounts[stat.index] ?? 0) > 0) {
    const sources = statSources(stat);
    for (let k = 0; k < sources.length; k++) {
      const source = sources[k];
      if (source === undefined) continue;
      const storage = i.storages.get(source);
      if (storage === undefined || !hasComponent(i.world, id, source)) continue;
      const value = storage.fields['value']?.[id] ?? 0;
      if (source.op === 'add') addBig += BigInt(value);
      else if (source.op === 'rate_bp') rateBig += BigInt(value);
      else {
        if (multBp === bucketMultBp) {
          i.scratchMultBp.length = 0;
          for (const mv of bucketMultBp) i.scratchMultBp.push(mv);
          multBp = i.scratchMultBp;
        }
        i.scratchMultBp.push(value);
      }
    }
  }
  const add = clampBigToSafeInt(addBig);
  const rateBp = clampBigToSafeInt(rateBig);
  if (add === 0 && rateBp === 0 && multBp.length === 0 && stat.quantize === 'none') {
    let clamped =
      (stat.curve.mode ?? 'mul') === 'mul' && !Number.isSafeInteger(base)
        ? (base * STAT_BASIS_POINTS_ONE) / STAT_BASIS_POINTS_ONE
        : base;
    if (stat.min !== undefined && clamped < stat.min) clamped = stat.min;
    if (stat.max !== undefined && clamped > stat.max) clamped = stat.max;
    return clamped === 0 ? 0 : clamped;
  }
  const result = evaluateStat(stat, base, add, rateBp, multBp);
  if (multBp === i.scratchMultBp) i.scratchMultBp.length = 0;
  return result;
}

export function hasEntityModifier(i: DomainInternals, stat: StatRef, id: EntityId): boolean {
  if ((i.activeEntityModCounts[stat.index] ?? 0) === 0 || !isAliveEntity(i, id)) return false;
  return statSources(stat).some((ref) => i.storages.has(ref) && hasComponent(i.world, id, ref));
}

function isStatApplicable(
  i: DomainInternals,
  ctx: SystemContext,
  statId: string,
  id: EntityId,
): boolean {
  const predicates = i.statBindings.get(statId);
  if (predicates === undefined || predicates.length === 0) return true;
  return predicates.some((pred) => pred(ctx, id));
}

export function modifiersOfEntity(
  i: DomainInternals,
  ctx: SystemContext,
  id: EntityId,
): readonly ModifierSource[] {
  const out: ModifierSource[] = [];
  for (const source of allModifierSources()) {
    if ((i.activeEntityModCounts[source.stat.index] ?? 0) === 0) continue;
    const storage = i.storages.get(source);
    if (storage === undefined || !hasComponent(i.world, id, source)) continue;
    out.push({
      stat: source.stat.id,
      source: source.id,
      op: source.op,
      value: storage.fields['value']?.[id] ?? 0,
      scope: 'entity',
    });
  }
  const meta = getEntityFactionAndTags(i, id);
  if (meta !== null) {
    const applicabilityCache = new Map<string, boolean>();
    for (const domainMap of i.modifierDomains.values()) {
      const entries = domainMap.get(meta.faction);
      if (entries === undefined) continue;
      for (const entry of entries) {
        if (!matchesSubjectTags(entry.tags, meta.subjectTags)) continue;
        let applicable = applicabilityCache.get(entry.stat);
        if (applicable === undefined) {
          applicable = isStatApplicable(i, ctx, entry.stat, id);
          applicabilityCache.set(entry.stat, applicable);
        }
        if (!applicable) continue;
        out.push({
          stat: entry.stat,
          source: entry.source,
          op: entry.op,
          value: entry.value,
          scope: 'faction',
        });
      }
    }
  }
  return out.sort(
    (a, b) =>
      compareCodeUnit(a.stat, b.stat) ||
      compareCodeUnit(a.source, b.source) ||
      compareCodeUnit(a.scope ?? '', b.scope ?? '') ||
      compareCodeUnit(a.op, b.op) ||
      a.value - b.value,
  );
}

function modifierByFactionEqual(
  factions: readonly number[],
  a: Readonly<Record<number, readonly FactionModifierEntry[]>>,
  b: Readonly<Record<number, readonly FactionModifierEntry[]>>,
): boolean {
  if (Object.keys(a).length !== Object.keys(b).length) return false;
  for (const faction of factions) {
    const ae = a[faction];
    const be = b[faction];
    if (ae === undefined || be === undefined || !modifierEntriesEqual(ae, be)) return false;
  }
  return true;
}

export function buildFactionModifiersSnapshot(
  i: DomainInternals,
  observer: FactionId,
): FactionModifiersSnapshot {
  const cached = i.factionModifiersSnapshotCache.get(observer);
  if (cached !== undefined && cached.checkedEpoch === i.modifierEpoch) return cached.value;
  const isOmniscient = i.omniscientFactions.has(observer);
  const byFaction: Record<number, FactionModifierEntry[]> = {};
  for (const faction of i.factionList) {
    const collected: FactionModifierEntry[] = [];
    for (const domainId of [...i.modifierDomains.keys()].sort()) {
      const entries = i.modifierDomains.get(domainId)?.get(faction);
      if (entries === undefined) continue;
      for (const entry of entries) {
        if (faction === observer || isOmniscient || entry.visibility !== 'faction') {
          collected.push(entry);
        }
      }
    }
    collected.sort((a, b) => compareCodeUnit(a.domain, b.domain) || compareModifierEntry(a, b));
    byFaction[faction] = collected;
  }
  if (
    cached !== undefined &&
    modifierByFactionEqual(i.factionList, cached.value.byFaction, byFaction)
  ) {
    cached.checkedEpoch = i.modifierEpoch;
    return cached.value;
  }
  const observerEpoch = cached === undefined ? 1 : cached.observerEpoch + 1;
  const value: FactionModifiersSnapshot = { epoch: observerEpoch, byFaction };
  i.factionModifiersSnapshotCache.set(observer, {
    checkedEpoch: i.modifierEpoch,
    observerEpoch,
    value,
  });
  return value;
}

export function buildFactionUnlocksSnapshot(
  i: DomainInternals,
  observer: FactionId,
): FactionUnlocksSnapshot {
  const cached = i.factionUnlocksSnapshotCache.get(observer);
  if (cached !== undefined && cached.checkedEpoch === i.unlockEpoch) return cached.value;
  const set = new Set<string>();
  for (const domainMap of i.unlockDomains.values()) {
    for (const id of domainMap.get(observer) ?? []) set.add(id);
  }
  const unlocks = [...set].sort();
  if (cached !== undefined && stringArraysEqual(cached.value.unlocks, unlocks)) {
    cached.checkedEpoch = i.unlockEpoch;
    return cached.value;
  }
  const observerEpoch = cached === undefined ? 1 : cached.observerEpoch + 1;
  const value: FactionUnlocksSnapshot = { epoch: observerEpoch, unlocks };
  i.factionUnlocksSnapshotCache.set(observer, {
    checkedEpoch: i.unlockEpoch,
    observerEpoch,
    value,
  });
  return value;
}
