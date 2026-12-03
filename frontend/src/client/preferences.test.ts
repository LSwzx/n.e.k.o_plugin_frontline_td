// Preferences sanitization, preset detection, persistence round-trip, storage
// resilience, and ?capture= isolation tests (ADR 0070).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalPreferencesStorage, type PreferencesStorage } from '../host/storage';
import {
  applyGraphicsPreset,
  DEFAULT_GRAPHICS,
  detectGraphicsPreset,
  GRAPHICS_PRESETS,
  hydratePreferences,
  patchGraphicsPreference,
  resetGraphicsPreferences,
  sanitizePreferences,
} from './preferences';
import { useUiStore } from './ui-store';

function memoryStorage(initial: unknown = null): PreferencesStorage & { saved: unknown[] } {
  let current = initial;
  const saved: unknown[] = [];
  return {
    saved,
    load: () => current,
    save: (v) => {
      current = v;
      saved.push(v);
    },
  };
}

describe('preferences', () => {
  const originalLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  beforeEach(() => {
    useUiStore.getState().reset();
    hydratePreferences(memoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalLocalStorageDesc !== undefined) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });

  it('sanitizes corrupt payloads safely and filters invalid keybinding overrides', () => {
    expect(sanitizePreferences(null)).toEqual({
      schemaVersion: 1,
      graphics: DEFAULT_GRAPHICS,
      keybindings: {},
    });

    const cleaned = sanitizePreferences({
      schemaVersion: 99,
      language: 'fr',
      graphics: {
        renderCost: { n8ao: false, dprCap: 99, bloom: 'yes' },
        grassDensity: 3.5,
        info2d: false,
      },
      keybindings: {
        'global.pause': [{ code: 'KeyP' }],
        'global.escape': [{ code: 'KeyM' }],
      },
    });
    expect(cleaned.language).toBeUndefined();
    expect(cleaned.graphics).toEqual({
      renderCost: { ...DEFAULT_GRAPHICS.renderCost, n8ao: false, dprCap: 0 },
      grassDensity: 1,
      info2d: false,
    });
    expect(cleaned.keybindings).toEqual({ 'global.pause': [{ code: 'KeyP' }] });
  });

  it('detects presets and updates ui-store + storage cleanly', () => {
    expect(detectGraphicsPreset(GRAPHICS_PRESETS.low)).toBe('low');
    expect(detectGraphicsPreset(GRAPHICS_PRESETS.medium)).toBe('medium');
    expect(detectGraphicsPreset(GRAPHICS_PRESETS.high)).toBe('high');

    const store = memoryStorage();
    hydratePreferences(store);
    applyGraphicsPreset('low');
    expect(useUiStore.getState().renderCost.n8ao).toBe(false);
    expect(useUiStore.getState().grassDensity).toBe(0);

    patchGraphicsPreference({ grassDensity: 0.35 });
    expect(
      detectGraphicsPreset({
        renderCost: useUiStore.getState().renderCost,
        grassDensity: useUiStore.getState().grassDensity,
        info2d: useUiStore.getState().info2d,
      }),
    ).toBe('custom');
    expect(store.saved.length).toBe(2);
  });

  it('preserves info2d across useUiStore.reset() while resetting per-match UI flags', () => {
    const store = memoryStorage();
    hydratePreferences(store);
    patchGraphicsPreference({ info2d: false, grassDensity: 0.4, renderCost: { bloom: false } });
    useUiStore.getState().toggleDebugPanel();
    useUiStore.getState().toggleLogisticsOverlay();
    useUiStore.getState().toggleKeymapHelp();
    useUiStore.getState().toggleMinimap();

    useUiStore.getState().reset();

    const ui = useUiStore.getState();
    expect(ui.info2d).toBe(false);
    expect(ui.grassDensity).toBe(0.4);
    expect(ui.renderCost.bloom).toBe(false);
    expect(ui.debugPanelOpen).toBe(false);
    expect(ui.logisticsOverlay).toBe(false);
    expect(ui.keymapHelpOpen).toBe(false);
    expect(ui.minimapOpen).toBe(true);
  });

  it('preserves info2d when resetting Graphics preferences', () => {
    const store = memoryStorage();
    hydratePreferences(store);
    patchGraphicsPreference({ info2d: false });
    applyGraphicsPreset('low');
    expect(useUiStore.getState().info2d).toBe(false);
    expect(useUiStore.getState().grassDensity).toBe(0);

    resetGraphicsPreferences();

    const ui = useUiStore.getState();
    expect(ui.renderCost).toEqual(DEFAULT_GRAPHICS.renderCost);
    expect(ui.grassDensity).toBe(DEFAULT_GRAPHICS.grassDensity);
    expect(ui.info2d).toBe(false);
    expect(store.saved.at(-1)).toMatchObject({
      graphics: {
        renderCost: DEFAULT_GRAPHICS.renderCost,
        grassDensity: DEFAULT_GRAPHICS.grassDensity,
        info2d: false,
      },
    });
  });

  it('skips storage reads and writes in ?capture= mode', async () => {
    vi.resetModules();
    vi.stubGlobal('location', { search: '?capture=open' });
    await import('../i18n');
    const [prefsMod, uiMod] = await Promise.all([import('./preferences'), import('./ui-store')]);

    const loadSpy = vi.fn(() => ({
      schemaVersion: 1,
      language: 'en',
      graphics: {
        renderCost: prefsMod.GRAPHICS_PRESETS.low.renderCost,
        grassDensity: 0,
        info2d: false,
      },
      keybindings: { 'global.pause': [{ code: 'KeyP' }] },
    }));
    const saveSpy = vi.fn();
    const onKeybindings = vi.fn();

    const hydrated = prefsMod.hydratePreferences({ load: loadSpy, save: saveSpy }, onKeybindings);

    expect(loadSpy).not.toHaveBeenCalled();
    expect(hydrated.graphics).toEqual(prefsMod.DEFAULT_GRAPHICS);
    expect(hydrated.keybindings).toEqual({});
    expect(uiMod.useUiStore.getState().info2d).toBe(true);
    expect(onKeybindings).toHaveBeenCalledWith({});

    prefsMod.applyGraphicsPreset('low');
    prefsMod.patchGraphicsPreference({ info2d: false });
    prefsMod.resetGraphicsPreferences();
    prefsMod.setLanguagePreference('en');
    prefsMod.setKeybindingsPreference({ 'global.pause': [{ code: 'KeyP' }] });

    expect(saveSpy).not.toHaveBeenCalled();
    vi.resetModules();
  });

  it('recovers cleanly from corrupt JSON in localStorage', () => {
    const rawMap = new Map<string, string>([['test.prefs.corrupt', '{not-valid-json']]);
    const fakeStorage: Storage = {
      get length() {
        return rawMap.size;
      },
      clear: () => {
        rawMap.clear();
      },
      getItem: (k) => rawMap.get(k) ?? null,
      key: (i) => Array.from(rawMap.keys())[i] ?? null,
      removeItem: (k) => {
        rawMap.delete(k);
      },
      setItem: (k, v) => {
        rawMap.set(k, v);
      },
    };
    vi.stubGlobal('localStorage', fakeStorage);

    const storage = createLocalPreferencesStorage('test.prefs.corrupt');
    expect(storage.load()).toBeNull();
    const hydrated = hydratePreferences(storage);
    expect(hydrated.graphics).toEqual(DEFAULT_GRAPHICS);
    expect(hydrated.keybindings).toEqual({});
  });

  it('survives localStorage SecurityError and QuotaExceededError without throwing', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Access denied', 'SecurityError');
      },
    });

    const blockedStorage = createLocalPreferencesStorage('test.prefs.blocked');
    expect(blockedStorage.load()).toBeNull();
    expect(() => {
      blockedStorage.save({ schemaVersion: 1 });
    }).not.toThrow();

    const throwingStorage: Storage = {
      length: 0,
      clear: () => undefined,
      getItem: () => {
        throw new DOMException('Denied', 'SecurityError');
      },
      key: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: throwingStorage,
    });

    const quotaStorage = createLocalPreferencesStorage('test.prefs.quota');
    expect(quotaStorage.load()).toBeNull();
    expect(() => {
      quotaStorage.save({ schemaVersion: 1 });
    }).not.toThrow();
    expect(() => hydratePreferences(quotaStorage)).not.toThrow();
    expect(() => {
      patchGraphicsPreference({ info2d: false });
    }).not.toThrow();
  });
});
