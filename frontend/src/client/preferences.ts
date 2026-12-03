// User preferences coordinator (ADR 0070): separates cross-match preferences
// (language, graphics quality, keybindings) from per-match client state,
// sanitizes persisted payloads, and skips reads/writes in ?capture= mode.
import i18n from 'i18next';
import { createLocalPreferencesStorage, type PreferencesStorage } from '../host/storage';
import { DEFAULT_OVERRIDES, type KeybindingOverrides } from '../input/keymap';
import { sanitizeOverrides } from '../input/keymap-conflicts';
import { getCapture } from './capture-mode';
import { useUiStore, type RenderCostToggles } from './ui-store';

export type SupportedLanguage = 'zh-CN' | 'en';
export type GraphicsPresetId = 'low' | 'medium' | 'high' | 'custom';

export interface GraphicsPreferences {
  readonly renderCost: Readonly<RenderCostToggles>;
  readonly grassDensity: number;
  readonly info2d: boolean;
}

export interface UserPreferencesV1 {
  readonly schemaVersion: 1;
  readonly language?: SupportedLanguage;
  readonly graphics: GraphicsPreferences;
  readonly keybindings: KeybindingOverrides;
}

export const GRAPHICS_PRESETS: Readonly<
  Record<Exclude<GraphicsPresetId, 'custom'>, GraphicsPreferences>
> = {
  low: {
    renderCost: {
      n8ao: false,
      bloom: false,
      smaa: false,
      shadows: false,
      scatter: false,
      dprCap: 1,
    },
    grassDensity: 0,
    info2d: true,
  },
  medium: {
    renderCost: {
      n8ao: false,
      bloom: true,
      smaa: true,
      shadows: true,
      scatter: true,
      dprCap: 1.5,
    },
    grassDensity: 0.6,
    info2d: true,
  },
  high: {
    renderCost: {
      n8ao: true,
      bloom: true,
      smaa: true,
      shadows: true,
      scatter: true,
      dprCap: 0,
    },
    grassDensity: 1,
    info2d: true,
  },
};

export const DEFAULT_GRAPHICS: GraphicsPreferences = GRAPHICS_PRESETS.high;

export function detectGraphicsPreset(g: GraphicsPreferences): GraphicsPresetId {
  for (const id of ['low', 'medium', 'high'] as const) {
    const p = GRAPHICS_PRESETS[id];
    if (
      g.renderCost.n8ao === p.renderCost.n8ao &&
      g.renderCost.bloom === p.renderCost.bloom &&
      g.renderCost.smaa === p.renderCost.smaa &&
      g.renderCost.shadows === p.renderCost.shadows &&
      g.renderCost.scatter === p.renderCost.scatter &&
      g.renderCost.dprCap === p.renderCost.dprCap &&
      Math.abs(g.grassDensity - p.grassDensity) < 0.01
    ) {
      return id;
    }
  }
  return 'custom';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeDprCap(raw: unknown, fallback: number): number {
  return raw === 0 || raw === 1 || raw === 1.5 ? raw : fallback;
}

function sanitizeGrassDensity(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, Math.round(raw * 100) / 100));
}

function sanitizeGraphicsPreferences(raw: unknown): GraphicsPreferences {
  if (!isRecord(raw)) {
    return DEFAULT_GRAPHICS;
  }
  const rc = isRecord(raw['renderCost']) ? raw['renderCost'] : {};
  const d = DEFAULT_GRAPHICS.renderCost;
  return {
    renderCost: {
      n8ao: typeof rc['n8ao'] === 'boolean' ? rc['n8ao'] : d.n8ao,
      bloom: typeof rc['bloom'] === 'boolean' ? rc['bloom'] : d.bloom,
      smaa: typeof rc['smaa'] === 'boolean' ? rc['smaa'] : d.smaa,
      shadows: typeof rc['shadows'] === 'boolean' ? rc['shadows'] : d.shadows,
      scatter: typeof rc['scatter'] === 'boolean' ? rc['scatter'] : d.scatter,
      dprCap: sanitizeDprCap(rc['dprCap'], d.dprCap),
    },
    grassDensity: sanitizeGrassDensity(raw['grassDensity'], DEFAULT_GRAPHICS.grassDensity),
    info2d: typeof raw['info2d'] === 'boolean' ? raw['info2d'] : DEFAULT_GRAPHICS.info2d,
  };
}

export function sanitizePreferences(raw: unknown): UserPreferencesV1 {
  if (!isRecord(raw)) {
    return {
      schemaVersion: 1,
      graphics: DEFAULT_GRAPHICS,
      keybindings: DEFAULT_OVERRIDES,
    };
  }
  const language =
    raw['language'] === 'zh-CN' || raw['language'] === 'en' ? raw['language'] : undefined;
  return {
    schemaVersion: 1,
    ...(language !== undefined ? { language } : {}),
    graphics: sanitizeGraphicsPreferences(raw['graphics']),
    keybindings: sanitizeOverrides(raw['keybindings']),
  };
}

let activeStorage: PreferencesStorage = createLocalPreferencesStorage();
let currentPrefs: UserPreferencesV1 = {
  schemaVersion: 1,
  graphics: DEFAULT_GRAPHICS,
  keybindings: DEFAULT_OVERRIDES,
};

function persistCurrent(): void {
  if (getCapture() !== null) {
    return;
  }
  activeStorage.save(currentPrefs);
}

function applyGraphicsToUiStore(graphics: GraphicsPreferences): void {
  const ui = useUiStore.getState();
  ui.setRenderCost(graphics.renderCost);
  ui.setGrassDensity(graphics.grassDensity);
  ui.setInfo2d(graphics.info2d);
}

function readGraphicsFromUiStore(): GraphicsPreferences {
  const ui = useUiStore.getState();
  return {
    renderCost: { ...ui.renderCost },
    grassDensity: ui.grassDensity,
    info2d: ui.info2d,
  };
}

export function hydratePreferences(
  storage: PreferencesStorage = createLocalPreferencesStorage(),
  onKeybindings?: (overrides: KeybindingOverrides) => void,
): UserPreferencesV1 {
  activeStorage = storage;
  if (getCapture() !== null) {
    currentPrefs = {
      schemaVersion: 1,
      graphics: DEFAULT_GRAPHICS,
      keybindings: DEFAULT_OVERRIDES,
    };
    applyGraphicsToUiStore(DEFAULT_GRAPHICS);
    onKeybindings?.(DEFAULT_OVERRIDES);
    return currentPrefs;
  }
  currentPrefs = sanitizePreferences(activeStorage.load());
  if (currentPrefs.language !== undefined && i18n.language !== currentPrefs.language) {
    void i18n.changeLanguage(currentPrefs.language);
  }
  applyGraphicsToUiStore(currentPrefs.graphics);
  onKeybindings?.(currentPrefs.keybindings);
  return currentPrefs;
}

export function setLanguagePreference(language: SupportedLanguage): void {
  void i18n.changeLanguage(language);
  currentPrefs = { ...currentPrefs, language };
  persistCurrent();
}

function setGraphicsPreference(graphics: GraphicsPreferences): void {
  const sanitized = sanitizeGraphicsPreferences(graphics);
  applyGraphicsToUiStore(sanitized);
  currentPrefs = { ...currentPrefs, graphics: sanitized };
  persistCurrent();
}

export function patchGraphicsPreference(patch: {
  readonly renderCost?: Partial<RenderCostToggles>;
  readonly grassDensity?: number;
  readonly info2d?: boolean;
}): void {
  const prev = readGraphicsFromUiStore();
  setGraphicsPreference({
    renderCost: { ...prev.renderCost, ...patch.renderCost },
    grassDensity: patch.grassDensity ?? prev.grassDensity,
    info2d: patch.info2d ?? prev.info2d,
  });
}

export function applyGraphicsPreset(preset: Exclude<GraphicsPresetId, 'custom'>): void {
  const base = GRAPHICS_PRESETS[preset];
  const prev = readGraphicsFromUiStore();
  setGraphicsPreference({
    renderCost: { ...base.renderCost },
    grassDensity: base.grassDensity,
    info2d: prev.info2d,
  });
}

export function resetGraphicsPreferences(): void {
  const prev = readGraphicsFromUiStore();
  setGraphicsPreference({
    renderCost: { ...DEFAULT_GRAPHICS.renderCost },
    grassDensity: DEFAULT_GRAPHICS.grassDensity,
    info2d: prev.info2d,
  });
}

export function setKeybindingsPreference(overrides: KeybindingOverrides): void {
  currentPrefs = { ...currentPrefs, keybindings: overrides };
  persistCurrent();
}
