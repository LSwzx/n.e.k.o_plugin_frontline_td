// Conflict detection, 3-slot binding/swap evaluation, conflict-safe reset,
// and fixpoint payload sanitization for keybindings (ADR 0048/0070).
import {
  actionById,
  chordEquals,
  chordKey,
  chordsFor,
  DEFAULT_OVERRIDES,
  isBareChord,
  isBindableCode,
  isReservedChord,
  KEY_ACTIONS,
  MAX_CHORDS_PER_ACTION,
  type KeybindingAction,
  type KeybindingOverrides,
  type KeyChord,
  type KeyInputKind,
  type KeyLayer,
} from './keymap';

export interface SlotConflict {
  readonly actionId: string;
  readonly slotIndex: number;
  readonly chord: KeyChord;
}

type SlotBindRejectReason = 'uneditable' | 'reserved' | 'held_requires_bare';

export type SlotBindResult =
  | { readonly status: 'ok'; readonly nextOverrides: KeybindingOverrides }
  | { readonly status: 'rejected'; readonly reason: SlotBindRejectReason }
  | {
      readonly status: 'conflict';
      readonly conflict: SlotConflict;
      readonly canSwap: boolean;
      readonly swapOverrides?: KeybindingOverrides;
    };

export type ResetActionResult =
  | { readonly status: 'ok'; readonly nextOverrides: KeybindingOverrides }
  | {
      readonly status: 'conflict';
      readonly conflict: SlotConflict;
      readonly forceOverrides: KeybindingOverrides;
    };

// Two actions conflict when their chords land in dispatch layers that can be
// live at the same time (same layer, or global vs any mode layer).
function layersConflict(a: KeyLayer, b: KeyLayer): boolean {
  return a === b || a === 'global' || b === 'global';
}

// Hidden unimplemented placeholder actions (e.g. build.category.1..9) must not
// participate in conflict detection, swap targets, or override sanitization.
function isConflictParticipant(action: KeybindingAction): boolean {
  return action.hiddenInSettings !== true;
}

// Held camera keys (WASD / Q / E) stay active while Shift is held, so a held
// binding conflicts with both bare `code` and `Shift+code` intent bindings.
function chordsConflict(
  aKind: KeyInputKind,
  aChord: KeyChord,
  bKind: KeyInputKind,
  bChord: KeyChord,
): boolean {
  if (chordEquals(aChord, bChord)) {
    return true;
  }
  if (aKind === 'held' && bKind === 'intent') {
    return aChord.code === bChord.code && bChord.ctrl !== true && bChord.alt !== true;
  }
  if (bKind === 'held' && aKind === 'intent') {
    return bChord.code === aChord.code && aChord.ctrl !== true && aChord.alt !== true;
  }
  return false;
}

function sameChordList(a: readonly KeyChord[], b: readonly KeyChord[]): boolean {
  return a.length === b.length && a.every((c, i) => b[i] !== undefined && chordEquals(c, b[i]));
}

function cleanOverrideMap(draft: Record<string, readonly KeyChord[]>): KeybindingOverrides {
  const out: Record<string, readonly KeyChord[]> = {};
  for (const action of KEY_ACTIONS) {
    const list = draft[action.id];
    if (list !== undefined && list.length > 0 && !sameChordList(list, action.chords)) {
      out[action.id] = list;
    }
  }
  return out;
}

function normalizeCandidate(c: KeyChord): KeyChord {
  return {
    code: c.code,
    ...(c.ctrl === true ? { ctrl: true } : {}),
    ...(c.alt === true ? { alt: true } : {}),
    ...(c.shift === true ? { shift: true } : {}),
  };
}

function findConflictWithOverrides(
  action: KeybindingAction,
  slotIndex: number,
  candidate: KeyChord,
  overrides: KeybindingOverrides,
  ignoreSlot?: { readonly actionId: string; readonly slotIndex: number },
): SlotConflict | null {
  const currentOwn = chordsFor(action, overrides);
  for (let i = 0; i < currentOwn.length; i += 1) {
    if (i === slotIndex) {
      continue;
    }
    if (ignoreSlot?.actionId === action.id && ignoreSlot.slotIndex === i) {
      continue;
    }
    const existing = currentOwn[i];
    if (
      existing !== undefined &&
      chordsConflict(action.inputKind, candidate, action.inputKind, existing)
    ) {
      return { actionId: action.id, slotIndex: i, chord: existing };
    }
  }
  for (const other of KEY_ACTIONS) {
    if (
      other.id === action.id ||
      !isConflictParticipant(other) ||
      !layersConflict(other.layer, action.layer)
    ) {
      continue;
    }
    const existingList = chordsFor(other, overrides);
    for (let i = 0; i < existingList.length; i += 1) {
      if (ignoreSlot?.actionId === other.id && ignoreSlot.slotIndex === i) {
        continue;
      }
      const existing = existingList[i];
      if (
        existing !== undefined &&
        chordsConflict(action.inputKind, candidate, other.inputKind, existing)
      ) {
        return { actionId: other.id, slotIndex: i, chord: existing };
      }
    }
  }
  return null;
}

export function findBindingConflict(
  actionId: string,
  next: readonly KeyChord[],
  overrides: KeybindingOverrides,
): SlotConflict | null {
  const action = actionById(actionId);
  if (action === undefined) {
    return null;
  }
  for (let i = 0; i < next.length; i += 1) {
    const candidate = next[i];
    if (candidate === undefined) {
      continue;
    }
    const hit = findConflictWithOverrides(action, i, candidate, overrides);
    if (hit !== null) {
      return hit;
    }
  }
  return null;
}

function replaceSlotChords(
  chords: readonly KeyChord[],
  slotIndex: number,
  nextChord: KeyChord,
): readonly KeyChord[] {
  const list = [...chords];
  if (slotIndex >= list.length) {
    list.push(nextChord);
  } else {
    list[slotIndex] = nextChord;
  }
  return list.slice(0, MAX_CHORDS_PER_ACTION);
}

export function evaluateSlotBind(
  actionId: string,
  slotIndex: number,
  rawCandidate: KeyChord,
  overrides: KeybindingOverrides,
): SlotBindResult {
  const action = actionById(actionId);
  if (action === undefined || action.bindable === false) {
    return { status: 'rejected', reason: 'uneditable' };
  }
  if (slotIndex < 0 || slotIndex >= MAX_CHORDS_PER_ACTION) {
    return { status: 'rejected', reason: 'uneditable' };
  }
  const candidate = normalizeCandidate(rawCandidate);
  if (!isBindableCode(candidate.code) || isReservedChord(candidate)) {
    return { status: 'rejected', reason: 'reserved' };
  }
  if (action.inputKind === 'held' && !isBareChord(candidate)) {
    return { status: 'rejected', reason: 'held_requires_bare' };
  }

  const currentChords = chordsFor(action, overrides);
  const existingAtSlot = currentChords[slotIndex];
  if (existingAtSlot !== undefined && chordEquals(existingAtSlot, candidate)) {
    return { status: 'ok', nextOverrides: overrides };
  }

  const conflict = findConflictWithOverrides(action, slotIndex, candidate, overrides);
  if (conflict === null) {
    const nextList = replaceSlotChords(currentChords, slotIndex, candidate);
    return {
      status: 'ok',
      nextOverrides: cleanOverrideMap({ ...overrides, [actionId]: nextList }),
    };
  }

  // Evaluate atomic swap with the conflicting slot when both slots carry chords.
  const other = actionById(conflict.actionId);
  if (
    other === undefined ||
    other.bindable === false ||
    existingAtSlot === undefined ||
    (other.inputKind === 'held' && !isBareChord(existingAtSlot)) ||
    isReservedChord(existingAtSlot)
  ) {
    return { status: 'conflict', conflict, canSwap: false };
  }

  // Check if binding `candidate` into `(actionId, slotIndex)` still hits a second
  // conflict once `(conflict.actionId, conflict.slotIndex)` is vacated.
  const secondConflict = findConflictWithOverrides(action, slotIndex, candidate, overrides, {
    actionId: conflict.actionId,
    slotIndex: conflict.slotIndex,
  });
  if (secondConflict !== null) {
    return { status: 'conflict', conflict, canSwap: false };
  }

  // Check if moving `existingAtSlot` into `(conflict.actionId, conflict.slotIndex)`
  // introduces any conflict with a third binding.
  const thirdPartyConflict = findConflictWithOverrides(
    other,
    conflict.slotIndex,
    existingAtSlot,
    overrides,
    { actionId, slotIndex },
  );
  if (thirdPartyConflict !== null) {
    return { status: 'conflict', conflict, canSwap: false };
  }

  if (
    conflict.actionId !== actionId &&
    chordsConflict(action.inputKind, candidate, other.inputKind, existingAtSlot)
  ) {
    return { status: 'conflict', conflict, canSwap: false };
  }

  if (conflict.actionId === actionId) {
    const swapped = [...currentChords];
    swapped[slotIndex] = conflict.chord;
    swapped[conflict.slotIndex] = existingAtSlot;
    return {
      status: 'conflict',
      conflict,
      canSwap: true,
      swapOverrides: cleanOverrideMap({ ...overrides, [actionId]: swapped }),
    };
  }

  const nextOwn = replaceSlotChords(currentChords, slotIndex, candidate);
  const nextOther = replaceSlotChords(
    chordsFor(other, overrides),
    conflict.slotIndex,
    existingAtSlot,
  );
  return {
    status: 'conflict',
    conflict,
    canSwap: true,
    swapOverrides: cleanOverrideMap({
      ...overrides,
      [actionId]: nextOwn,
      [other.id]: nextOther,
    }),
  };
}

export function clearActionSlot(
  actionId: string,
  slotIndex: number,
  overrides: KeybindingOverrides,
): KeybindingOverrides | null {
  const action = actionById(actionId);
  if (action === undefined || action.bindable === false) {
    return null;
  }
  const current = chordsFor(action, overrides);
  if (current.length <= 1 || slotIndex < 0 || slotIndex >= current.length) {
    return null;
  }
  const nextList = current.filter((_, index) => index !== slotIndex);
  return cleanOverrideMap({ ...overrides, [actionId]: nextList });
}

export function evaluateResetAction(
  actionId: string,
  overrides: KeybindingOverrides,
): ResetActionResult {
  const action = actionById(actionId);
  if (action === undefined || overrides[actionId] === undefined) {
    return { status: 'ok', nextOverrides: overrides };
  }
  const withoutAction: Record<string, readonly KeyChord[]> = {};
  for (const [id, list] of Object.entries(overrides)) {
    if (id !== actionId) {
      withoutAction[id] = list;
    }
  }
  const conflict = findBindingConflict(actionId, action.chords, withoutAction);
  if (conflict === null) {
    return { status: 'ok', nextOverrides: withoutAction };
  }

  // Force-reset drops conflicting overrides cleanly while preserving all unrelated ones.
  const forcedDraft: Record<string, readonly KeyChord[]> = { ...withoutAction };
  for (const defChord of action.chords) {
    for (const other of KEY_ACTIONS) {
      if (
        other.id === actionId ||
        !isConflictParticipant(other) ||
        !layersConflict(other.layer, action.layer)
      ) {
        continue;
      }
      const list = forcedDraft[other.id];
      if (list === undefined) {
        continue;
      }
      const filtered = list.filter(
        (entry) => !chordsConflict(action.inputKind, defChord, other.inputKind, entry),
      );
      if (filtered.length !== list.length) {
        if (filtered.length > 0) {
          forcedDraft[other.id] = filtered;
        } else {
          Reflect.deleteProperty(forcedDraft, other.id);
        }
      }
    }
  }
  return {
    status: 'conflict',
    conflict,
    forceOverrides: sanitizeOverrides(forcedDraft),
  };
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseChord(value: unknown): KeyChord | null {
  if (!isRecord(value)) {
    return null;
  }
  const code = value['code'];
  if (typeof code !== 'string' || !isBindableCode(code)) {
    return null;
  }
  return {
    code,
    ...(value['ctrl'] === true ? { ctrl: true } : {}),
    ...(value['alt'] === true ? { alt: true } : {}),
    ...(value['shift'] === true ? { shift: true } : {}),
  };
}

// Validate a persisted payload to a fixpoint: unknown actions, uneditable
// actions, malformed/reserved chords, modified held chords, and cross-layer
// shadowing overrides are dropped cleanly.
export function sanitizeOverrides(raw: unknown): KeybindingOverrides {
  if (!isRecord(raw)) {
    return DEFAULT_OVERRIDES;
  }
  const requested = new Map<string, readonly KeyChord[]>();
  for (const [id, value] of Object.entries(raw)) {
    const action = actionById(id);
    if (action === undefined || action.bindable === false || !Array.isArray(value)) {
      continue;
    }
    const seen = new Set<string>();
    const chords: KeyChord[] = [];
    for (const entry of value) {
      const parsed = parseChord(entry);
      if (parsed === null || isReservedChord(parsed)) {
        continue;
      }
      if (action.inputKind === 'held' && !isBareChord(parsed)) {
        continue;
      }
      const key = chordKey(parsed);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      chords.push(parsed);
      if (chords.length >= MAX_CHORDS_PER_ACTION) {
        break;
      }
    }
    if (chords.length > 0 && !sameChordList(chords, action.chords)) {
      requested.set(id, chords);
    }
  }
  if (requested.size === 0) {
    return DEFAULT_OVERRIDES;
  }

  let current: Record<string, readonly KeyChord[]> = Object.fromEntries(requested);
  for (let pass = 0; pass <= KEY_ACTIONS.length; pass += 1) {
    const released = new Set(Object.keys(current));
    const defaultOwners: Record<
      KeyLayer,
      Map<string, { readonly actionId: string; readonly kind: KeyInputKind }>
    > = {
      global: new Map(),
      command: new Map(),
      build: new Map(),
      logistics: new Map(),
    };
    const defaultHeldCodes = new Set<string>();
    for (const action of KEY_ACTIONS) {
      if (released.has(action.id) || !isConflictParticipant(action)) {
        continue;
      }
      for (const entry of action.chords) {
        defaultOwners[action.layer].set(chordKey(entry), {
          actionId: action.id,
          kind: action.inputKind,
        });
        if (action.inputKind === 'held') {
          defaultHeldCodes.add(entry.code);
        }
      }
    }

    const overrideClaims: Record<
      KeyLayer,
      Map<string, { readonly actionId: string; readonly kind: KeyInputKind }>
    > = {
      global: new Map(),
      command: new Map(),
      build: new Map(),
      logistics: new Map(),
    };
    const overrideHeldCodes = new Set<string>();
    const next: Record<string, readonly KeyChord[]> = {};
    let changed = false;

    for (const action of KEY_ACTIONS) {
      const candidate = current[action.id];
      if (candidate === undefined) {
        continue;
      }
      const kept = candidate.filter((entry) => {
        const key = chordKey(entry);
        // Check held vs intent Shift+bare collision against active defaults and overrides.
        if (action.inputKind === 'held') {
          if (defaultHeldCodes.has(entry.code) || overrideHeldCodes.has(entry.code)) {
            return false;
          }
          for (const other of KEY_ACTIONS) {
            if (other.id === action.id || released.has(other.id) || !isConflictParticipant(other)) {
              continue;
            }
            if (
              other.chords.some((c) => chordsConflict(action.inputKind, entry, other.inputKind, c))
            ) {
              return false;
            }
          }
        }
        if (
          action.inputKind === 'intent' &&
          entry.ctrl !== true &&
          entry.alt !== true &&
          (defaultHeldCodes.has(entry.code) || overrideHeldCodes.has(entry.code))
        ) {
          return false;
        }
        for (const layer of Object.keys(defaultOwners) as KeyLayer[]) {
          if (!layersConflict(layer, action.layer)) {
            continue;
          }
          const defOwner = defaultOwners[layer].get(key);
          if (defOwner !== undefined && defOwner.actionId !== action.id) {
            return false;
          }
          if (overrideClaims[layer].has(key)) {
            return false;
          }
          // If entry is a held key, ensure no claimed intent uses bare or Shift+code in that layer.
          if (action.inputKind === 'held') {
            if (
              defaultOwners[layer].has(entry.code) ||
              defaultOwners[layer].has(`Shift+${entry.code}`) ||
              overrideClaims[layer].has(entry.code) ||
              overrideClaims[layer].has(`Shift+${entry.code}`)
            ) {
              return false;
            }
          }
        }
        overrideClaims[action.layer].set(key, { actionId: action.id, kind: action.inputKind });
        if (action.inputKind === 'held') {
          overrideHeldCodes.add(entry.code);
        }
        return true;
      });
      if (kept.length !== candidate.length) {
        changed = true;
      }
      if (kept.length > 0 && !sameChordList(kept, action.chords)) {
        next[action.id] = kept;
      }
    }
    current = next;
    if (!changed) {
      break;
    }
  }
  return current;
}
