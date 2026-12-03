// Live keybinding store (ADR 0048/0070): holds the user override layer plus
// the resolved lookup tables so keyboard dispatch, pan tracking, help rail,
// HUD keycap badges, and settings UI all read from one source of truth.
import { create } from 'zustand';
import {
  DEFAULT_OVERRIDES,
  formatPrimaryChord,
  resolveKeybindings,
  type KeybindingOverrides,
  type KeyChord,
  type ResolvedKeybindings,
} from '../input/keymap';
import {
  clearActionSlot,
  evaluateResetAction,
  evaluateSlotBind,
  sanitizeOverrides,
  type ResetActionResult,
  type SlotBindResult,
} from '../input/keymap-conflicts';
import { setKeybindingsPreference } from './preferences';

export interface KeybindingState {
  readonly overrides: KeybindingOverrides;
  readonly resolved: ResolvedKeybindings;
  hydrate(overrides: KeybindingOverrides): void;
  bindSlot(actionId: string, slotIndex: number, chord: KeyChord): SlotBindResult;
  commitOverrides(overrides: KeybindingOverrides): void;
  clearSlot(actionId: string, slotIndex: number): boolean;
  resetAction(actionId: string): ResetActionResult;
  resetAll(): void;
}

function applyOverrides(
  set: (partial: Partial<KeybindingState>) => void,
  overrides: KeybindingOverrides,
  persist: boolean,
): void {
  if (persist) {
    setKeybindingsPreference(overrides);
  }
  set({ overrides, resolved: resolveKeybindings(overrides) });
}

export const useKeybindingStore = create<KeybindingState>()((set, get) => ({
  overrides: DEFAULT_OVERRIDES,
  resolved: resolveKeybindings(DEFAULT_OVERRIDES),
  hydrate: (overrides) => {
    applyOverrides(set, sanitizeOverrides(overrides), false);
  },
  bindSlot: (actionId, slotIndex, chord) => {
    const result = evaluateSlotBind(actionId, slotIndex, chord, get().overrides);
    if (result.status === 'ok') {
      applyOverrides(set, result.nextOverrides, true);
    }
    return result;
  },
  commitOverrides: (nextOverrides) => {
    applyOverrides(set, sanitizeOverrides(nextOverrides), true);
  },
  clearSlot: (actionId, slotIndex) => {
    const next = clearActionSlot(actionId, slotIndex, get().overrides);
    if (next === null) {
      return false;
    }
    applyOverrides(set, next, true);
    return true;
  },
  resetAction: (actionId) => {
    const result = evaluateResetAction(actionId, get().overrides);
    if (result.status === 'ok') {
      applyOverrides(set, result.nextOverrides, true);
    }
    return result;
  },
  resetAll: () => {
    applyOverrides(set, DEFAULT_OVERRIDES, true);
  },
}));

export function primaryKeyForAction(resolved: ResolvedKeybindings, actionId: string): string {
  return formatPrimaryChord(resolved.byAction.get(actionId) ?? []);
}

export function useActionPrimaryKey(actionId: string): string {
  return useKeybindingStore((s) => formatPrimaryChord(s.resolved.byAction.get(actionId) ?? []));
}
