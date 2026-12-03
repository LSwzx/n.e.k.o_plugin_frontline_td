// Preferences persistence adapter (ADR 0070): isolates raw browser storage
// behind a tiny interface so a future NEKO PluginStore backend can replace
// this single file without touching client stores or UI.

export interface PreferencesStorage {
  load(): unknown;
  save(value: unknown): void;
}

const PREFERENCES_STORAGE_KEY = 'frontline_td.prefs.v1';

function browserLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Sandboxed iframes can throw on accessing localStorage.
    return null;
  }
}

export function createLocalPreferencesStorage(
  key: string = PREFERENCES_STORAGE_KEY,
): PreferencesStorage {
  return {
    load(): unknown {
      const store = browserLocalStorage();
      if (store === null) {
        return null;
      }
      try {
        const raw = store.getItem(key);
        return raw === null ? null : (JSON.parse(raw) as unknown);
      } catch {
        return null;
      }
    },
    save(value: unknown): void {
      const store = browserLocalStorage();
      if (store === null) {
        return;
      }
      try {
        store.setItem(key, JSON.stringify(value));
      } catch {
        // Quota or private-browsing failures must never break input or rendering.
      }
    },
  };
}
