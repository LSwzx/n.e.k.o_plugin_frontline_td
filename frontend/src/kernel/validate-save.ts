import type { FactionModifierEntry, FactionModifierInput } from '../core/index';
import { getStatDef, parseContentId } from '../core/index';
import { canonicalizeModifierEntries, canonicalizeUnlocks } from './domains';
import type { SimInternals } from './internals';

export type EntitySave = {
  maxId: number;
  alive: number[];
  free: number[];
  generations: number[];
  data: Record<string, Record<string, Record<string, number>>>;
};

const MAX_U32 = 4294967295;
const MAX_MODIFIER_EPOCH = 0xfffffffe;
const MAX_TAG_SETS = 65536;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function validateSaveHeader(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new Error('save must be an object');
  }
  if (raw['format'] !== 1) {
    throw new Error(`unsupported save format ${String(raw['format'])}`);
  }
  const tick = raw['tick'];
  if (typeof tick !== 'number' || !Number.isSafeInteger(tick) || tick < 0) {
    throw new RangeError(`save has invalid tick: ${String(tick)}`);
  }
  const modifierEpoch = raw['modifierEpoch'];
  if (
    typeof modifierEpoch !== 'number' ||
    !Number.isInteger(modifierEpoch) ||
    modifierEpoch < 0 ||
    modifierEpoch > MAX_MODIFIER_EPOCH
  ) {
    throw new RangeError(`save has invalid modifierEpoch: ${String(modifierEpoch)}`);
  }
  const unlockEpoch = raw['unlockEpoch'];
  if (typeof unlockEpoch !== 'number' || !Number.isSafeInteger(unlockEpoch) || unlockEpoch < 0) {
    throw new RangeError(`save has invalid unlockEpoch: ${String(unlockEpoch)}`);
  }
  return raw;
}

export function restoreTagSets(i: SimInternals, rawTagSets: unknown): void {
  if (!Array.isArray(rawTagSets) || rawTagSets.length < 1 || rawTagSets.length > MAX_TAG_SETS) {
    throw new Error('save tagSets must be an array of length 1..65536');
  }
  const first: unknown = rawTagSets[0];
  if (!Array.isArray(first) || first.length !== 0) {
    throw new Error('save tagSets[0] must be an empty array');
  }
  const tagSets: string[][] = [[]];
  const tagSetMap = new Map<string, number>([['', 0]]);
  for (let idx = 1; idx < rawTagSets.length; idx++) {
    const rawTags: unknown = rawTagSets[idx];
    if (!Array.isArray(rawTags) || rawTags.length === 0) {
      throw new Error(`save tagSets[${idx}] must be a non-empty string array`);
    }
    const tags: string[] = [];
    for (let k = 0; k < rawTags.length; k++) {
      const tag: unknown = rawTags[k];
      if (typeof tag !== 'string' || parseContentId(tag) === null) {
        throw new Error(`save tagSets[${idx}] contains invalid tag id '${String(tag)}'`);
      }
      const prev = tags[k - 1];
      if (prev !== undefined && !(prev < tag)) {
        throw new Error(`save tagSets[${idx}] must be strictly sorted with no duplicates`);
      }
      tags.push(tag);
    }
    const key = tags.join('\0');
    if (tagSetMap.has(key)) {
      throw new Error(`save tagSets[${idx}] duplicates an existing tagSet`);
    }
    tagSets.push(tags);
    tagSetMap.set(key, idx);
  }
  i.tagSets = tagSets;
  i.tagSetMap = tagSetMap;
}

export function restoreModifierDomains(
  i: SimInternals,
  rawDomains: unknown,
  knownFactions: Set<number>,
): void {
  if (!isPlainObject(rawDomains)) {
    throw new Error('save modifierDomains must be an object');
  }
  i.modifierDomains.clear();
  for (const [domainId, byFaction] of Object.entries(rawDomains)) {
    if (!i.modifierDomainOwners.has(domainId)) {
      throw new Error(`save references unknown modifier domain '${domainId}'`);
    }
    if (!isPlainObject(byFaction)) {
      throw new Error(`save modifier domain '${domainId}' must be an object`);
    }
    const domainMap = new Map<number, FactionModifierEntry[]>();
    for (const [faction, entries] of Object.entries(byFaction)) {
      const factionId = Number(faction);
      if (
        !Number.isInteger(factionId) ||
        String(factionId) !== faction ||
        !knownFactions.has(factionId)
      ) {
        throw new Error(
          `save modifier domain '${domainId}' references unknown faction '${faction}'`,
        );
      }
      if (!Array.isArray(entries)) {
        throw new Error(`save modifier domain '${domainId}' entries must be an array`);
      }
      const validatedEntries: FactionModifierInput[] = [];
      for (const rawEntry of entries) {
        if (!isPlainObject(rawEntry)) {
          throw new Error(`save modifier domain '${domainId}' entry must be an object`);
        }
        if (rawEntry['domain'] !== domainId) {
          throw new Error(
            `save modifier domain '${domainId}' entry has mismatched domain '${String(rawEntry['domain'])}'`,
          );
        }
        const stat = rawEntry['stat'];
        if (typeof stat !== 'string' || getStatDef(stat) === undefined) {
          throw new Error(
            `save modifier domain '${domainId}' references unknown stat '${String(stat)}'`,
          );
        }
        const op = rawEntry['op'];
        if (op !== 'add' && op !== 'rate_bp' && op !== 'mult_bp') {
          throw new Error(`save modifier domain '${domainId}' has invalid op '${String(op)}'`);
        }
        const value = rawEntry['value'];
        if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
          throw new RangeError(
            `save modifier domain '${domainId}' value must be a safe integer, got ${String(value)}`,
          );
        }
        const source = rawEntry['source'];
        if (typeof source !== 'string') {
          throw new Error(
            `save modifier domain '${domainId}' source must be a string, got ${typeof source}`,
          );
        }
        const tags = rawEntry['tags'];
        if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== 'string')) {
          throw new Error(`save modifier domain '${domainId}' has invalid tags`);
        }
        const visibility = rawEntry['visibility'];
        if (visibility !== 'all' && visibility !== 'faction') {
          throw new Error(
            `save modifier domain '${domainId}' has invalid visibility '${String(visibility)}'`,
          );
        }
        validatedEntries.push({
          stat,
          op,
          value,
          source,
          tags: tags as string[],
          visibility,
        });
      }
      const canonical = canonicalizeModifierEntries(domainId, validatedEntries);
      if (canonical.length > 0) {
        domainMap.set(factionId, canonical);
      }
    }
    if (domainMap.size > 0) {
      i.modifierDomains.set(domainId, domainMap);
    }
  }
}

export function restoreUnlockDomains(
  i: SimInternals,
  rawDomains: unknown,
  knownFactions: Set<number>,
): void {
  if (!isPlainObject(rawDomains)) {
    throw new Error('save unlockDomains must be an object');
  }
  i.unlockDomains.clear();
  for (const [domainId, byFaction] of Object.entries(rawDomains)) {
    if (!i.unlockDomainOwners.has(domainId)) {
      throw new Error(`save references unknown unlock domain '${domainId}'`);
    }
    if (!isPlainObject(byFaction)) {
      throw new Error(`save unlock domain '${domainId}' must be an object`);
    }
    const domainMap = new Map<number, string[]>();
    for (const [faction, ids] of Object.entries(byFaction)) {
      const factionId = Number(faction);
      if (
        !Number.isInteger(factionId) ||
        String(factionId) !== faction ||
        !knownFactions.has(factionId)
      ) {
        throw new Error(`save unlock domain '${domainId}' references unknown faction '${faction}'`);
      }
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
        throw new Error(`save unlock domain '${domainId}' unlock ids must be a string array`);
      }
      const canonical = canonicalizeUnlocks(ids as string[]);
      if (canonical.length > 0) {
        domainMap.set(factionId, canonical);
      }
    }
    if (domainMap.size > 0) {
      i.unlockDomains.set(domainId, domainMap);
    }
  }
}

export function validateEntitySave(rawEntities: unknown): EntitySave {
  if (!isPlainObject(rawEntities)) {
    throw new Error('save entities must be an object');
  }
  const maxId = rawEntities['maxId'];
  if (typeof maxId !== 'number' || !Number.isSafeInteger(maxId) || maxId < 0) {
    throw new RangeError(`save entities has invalid maxId: ${String(maxId)}`);
  }
  const alive = rawEntities['alive'];
  const free = rawEntities['free'];
  const generations = rawEntities['generations'];
  if (!Array.isArray(alive) || !Array.isArray(free) || !Array.isArray(generations)) {
    throw new Error('save entities alive/free/generations must be arrays');
  }
  if (generations.length !== maxId + 1) {
    throw new Error(
      `save generations length (${generations.length}) must equal maxId + 1 (${maxId + 1})`,
    );
  }
  for (let idx = 0; idx < generations.length; idx++) {
    const g: unknown = generations[idx];
    if (typeof g !== 'number' || !Number.isInteger(g) || g < 0 || g > MAX_U32) {
      throw new RangeError(`save generations[${idx}] must be a u32 integer, got ${String(g)}`);
    }
  }
  if (!isPlainObject(rawEntities['data'])) {
    throw new Error('save entities.data must be an object');
  }
  return rawEntities as unknown as EntitySave;
}

export function ensureGenerationsCapacity(i: SimInternals, requiredLength: number): void {
  if (requiredLength <= i.generations.length) {
    return;
  }
  let capacity = Math.max(1, i.generations.length);
  while (capacity < requiredLength) {
    capacity *= 2;
  }
  const next = new Uint32Array(capacity);
  next.set(i.generations);
  i.generations = next;
}
