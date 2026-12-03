// Controlled modal overlay stack (ADR 0070): single source of truth for
// full-screen system overlays (pause hub, settings workspace, and future
// forced picks/dialogs), input blocking, sim pause locking, and Esc back.
import { create } from 'zustand';
import type { SettingsTabId } from '../input/intents';

type SystemOverlayId = 'pause' | 'settings';

export interface OverlayEntry {
  readonly id: SystemOverlayId | (string & {});
  readonly blocksInput: boolean;
  readonly pausesSim: boolean;
  readonly dismissible: boolean;
  readonly tab?: SettingsTabId;
}

export type EscapeInterceptor = () => boolean;

export interface OverlayState {
  readonly stack: readonly OverlayEntry[];
  readonly willResumeOnClose: boolean;
  readonly activeTab: SettingsTabId;
  openPause(): void;
  openSettings(tab?: SettingsTabId): void;
  setSettingsTab(tab: SettingsTabId): void;
  pushOverlay(entry: OverlayEntry): void;
  popDismissible(): boolean;
  closeAll(force?: boolean): void;
  setWillResumeOnClose(willResume: boolean): void;
  registerEscapeInterceptor(fn: EscapeInterceptor): () => void;
  consumeEscape(): boolean;
  topOverlay(): OverlayEntry | null;
  hasInputBlocker(): boolean;
  hasSimPauseLock(): boolean;
  reset(): void;
}

const PAUSE_ENTRY: OverlayEntry = {
  id: 'pause',
  blocksInput: true,
  pausesSim: true,
  dismissible: true,
};

function makeSettingsEntry(tab: SettingsTabId): OverlayEntry {
  return {
    id: 'settings',
    blocksInput: true,
    pausesSim: true,
    dismissible: true,
    tab,
  };
}

function upsertTop(stack: readonly OverlayEntry[], entry: OverlayEntry): readonly OverlayEntry[] {
  return [...stack.filter((e) => e.id !== entry.id), entry];
}

export const useOverlayStore = create<OverlayState>()((set, get) => {
  const interceptors = new Set<EscapeInterceptor>();

  return {
    stack: [],
    willResumeOnClose: false,
    activeTab: 'general',
    openPause: () => {
      set((s) => ({
        stack: upsertTop(
          s.stack.filter((e) => e.id !== 'settings'),
          PAUSE_ENTRY,
        ),
      }));
    },
    openSettings: (tab) => {
      const targetTab = tab ?? get().activeTab;
      set((s) => ({
        activeTab: targetTab,
        // Ensure pause stays underneath so Esc walks back settings -> pause -> game.
        stack: upsertTop(
          s.stack.some((e) => e.id === 'pause') ? s.stack : upsertTop(s.stack, PAUSE_ENTRY),
          makeSettingsEntry(targetTab),
        ),
      }));
    },
    setSettingsTab: (tab) => {
      set((s) => ({
        activeTab: tab,
        stack: s.stack.map((e) => (e.id === 'settings' ? { ...e, tab } : e)),
      }));
    },
    pushOverlay: (entry) => {
      set((s) => ({ stack: upsertTop(s.stack, entry) }));
    },
    popDismissible: () => {
      const stack = get().stack;
      const top = stack[stack.length - 1];
      if (top === undefined || !top.dismissible) {
        return false;
      }
      set({ stack: stack.slice(0, -1) });
      return true;
    },
    closeAll: (force = false) => {
      set((s) => {
        if (s.stack.length === 0) {
          return s;
        }
        const next = force ? [] : s.stack.filter((e) => !e.dismissible);
        return next.length === s.stack.length ? s : { stack: next };
      });
    },
    setWillResumeOnClose: (willResumeOnClose) => {
      if (get().willResumeOnClose !== willResumeOnClose) {
        set({ willResumeOnClose });
      }
    },
    registerEscapeInterceptor: (fn) => {
      interceptors.add(fn);
      return () => {
        interceptors.delete(fn);
      };
    },
    consumeEscape: () => {
      for (const fn of [...interceptors].reverse()) {
        if (fn()) {
          return true;
        }
      }
      return get().popDismissible();
    },
    topOverlay: () => {
      const stack = get().stack;
      return stack[stack.length - 1] ?? null;
    },
    hasInputBlocker: () => get().stack.some((e) => e.blocksInput),
    hasSimPauseLock: () => get().stack.some((e) => e.pausesSim),
    reset: () => {
      interceptors.clear();
      set({ stack: [], willResumeOnClose: false, activeTab: 'general' });
    },
  };
});
