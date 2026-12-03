// Mode-layered keyboard translation (ADR 0048/0070): resolves KeyEventLike
// against the merged binding table — exact chords across MODE then GLOBAL
// first, then Shift-stripped fallback across MODE then GLOBAL — and prevents
// default browser actions. When a blocking modal overlay is active, only Esc
// passes through so the overlay stack handles dismissal cleanly.
import type { Intent, PrimaryMode } from './intents';
import { chordForEvent, chordKey, resolveKeybindings, type ResolvedKeybindings } from './keymap';

export interface KeyEventLike {
  code: string;
  key?: string;
  repeat: boolean;
  target: EventTarget | null;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export type ResolveKeybindings = () => ResolvedKeybindings;

const DEFAULT_RESOLVED: ResolvedKeybindings = resolveKeybindings();

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') {
    return false;
  }
  const el = target as { isContentEditable?: boolean; tagName?: string };
  if (el.isContentEditable === true) {
    return true;
  }
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}

export function intentForKey(
  event: KeyEventLike,
  mode: PrimaryMode,
  resolved: ResolvedKeybindings = DEFAULT_RESOLVED,
): Intent | null {
  if (event.repeat || isTextEntryTarget(event.target)) {
    return null;
  }
  const chord = chordForEvent(event);
  const exactKey = chordKey(chord);

  // Pass 1: exact chord match (mode layer wins over global).
  const exact = resolved.modes[mode].get(exactKey) ?? resolved.global.get(exactKey);
  if (exact !== undefined) {
    return exact;
  }

  // Pass 2: Shift-stripped fallback for legacy Shift+Space / Shift+1..9
  // gestures, checked only after all exact Shift+X bindings across both layers.
  if (chord.shift === true && chord.ctrl !== true && chord.alt !== true) {
    const bareKey = chordKey({ code: chord.code });
    const fallback = resolved.modes[mode].get(bareKey) ?? resolved.global.get(bareKey);
    if (fallback !== undefined) {
      return fallback;
    }
  }

  // Pass 3: layout-independent '?' fallback when neither Ctrl/Meta nor Alt is held.
  if (
    chord.ctrl !== true &&
    chord.alt !== true &&
    (event.key === '?' || (event.code === 'Slash' && chord.shift === true))
  ) {
    return { kind: 'ui.toggle_keymap_help' };
  }

  return null;
}

export function installKeyboard(
  target: Pick<HTMLElement, 'addEventListener' | 'removeEventListener'>,
  getMode: () => PrimaryMode,
  dispatch: (intent: Intent) => void,
  onShiftChange?: (held: boolean) => void,
  getResolved: ResolveKeybindings = () => DEFAULT_RESOLVED,
  isBlocked?: () => boolean,
): () => void {
  const handler = (event: Event): void => {
    const ke = event as KeyboardEvent;
    const blocked = isBlocked?.() === true;
    onShiftChange?.(blocked ? false : ke.shiftKey);
    if (blocked) {
      if (!ke.repeat && !ke.isComposing && ke.code === 'Escape') {
        ke.preventDefault();
        dispatch({ kind: 'escape' });
      }
      return;
    }
    const intent = intentForKey(ke, getMode(), getResolved());
    if (intent !== null) {
      event.preventDefault();
      dispatch(intent);
    }
  };
  target.addEventListener('keydown', handler);
  if (onShiftChange === undefined) {
    return () => {
      target.removeEventListener('keydown', handler);
    };
  }
  const onKeyUp = (event: Event): void => {
    onShiftChange(isBlocked?.() === true ? false : (event as KeyboardEvent).shiftKey);
  };
  const onBlur = (): void => {
    onShiftChange(false);
  };
  target.addEventListener('keyup', onKeyUp);
  target.addEventListener('blur', onBlur);
  return () => {
    target.removeEventListener('keydown', handler);
    target.removeEventListener('keyup', onKeyUp);
    target.removeEventListener('blur', onBlur);
  };
}
