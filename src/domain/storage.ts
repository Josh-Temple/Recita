import { normalizeDirection, normalizeProgressMap } from './language';
import type { AppSettings, LexisItem, ProgressRecord } from './types';

export const LEGACY_STORAGE_KEY = 'lexis_pwa_v1';
const FALLBACK_STATE_KEY = 'lexis_fallback_v4';
const SETTINGS_BOOT_KEY = 'lexis_boot_v4';
const DB_NAME = 'lexis_db';
const DB_VERSION = 1;
const STORE_NAME = 'kv';
const STATE_KEY = 'app_state_v4';

export interface PersistedState {
  schemaVersion: number;
  progress: Record<string, ProgressRecord>;
  customItems: LexisItem[];
  settings: AppSettings;
  updatedAt: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  language: 'en',
  learningMode: 'vocab',
  judgeMode: 'self',
  scale: '4',
  direction: 'target-ja',
  sessionSize: 20,
  speechRate: 1.0,
  echoHideJa: true,
  autoSpeakOnPrompt: true,
  autoSpeakOnReveal: false,
  swipeEnabled: true,
  slowThresholdMs: 4000,
  rsvpWpm: 280,
  dark: false,
};

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet<T>(key: string, value: T): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function hydrateState(raw: Partial<PersistedState> | null): PersistedState {
  const mergedSettings: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...(raw?.settings || {}),
    direction: normalizeDirection(raw?.settings?.direction),
    language: raw?.settings?.language === 'zh' ? 'zh' : 'en',
  };
  const customItems = Array.isArray(raw?.customItems)
    ? raw.customItems
        .filter((it) => Boolean(it && it.id && it.headword))
        .map((it) => ({ ...it, lang: it.lang === 'zh' ? ('zh' as const) : ('en' as const) }))
    : [];
  return {
    schemaVersion: 4,
    progress: normalizeProgressMap(raw?.progress),
    customItems,
    settings: mergedSettings,
    updatedAt: raw?.updatedAt || new Date().toISOString(),
  };
}

export function loadBootSettingsSync(): AppSettings {
  try {
    const bootRaw = localStorage.getItem(SETTINGS_BOOT_KEY);
    if (bootRaw) {
      return hydrateState({ settings: JSON.parse(bootRaw) }).settings;
    }
    const fallbackRaw = localStorage.getItem(FALLBACK_STATE_KEY);
    if (fallbackRaw) {
      return hydrateState(JSON.parse(fallbackRaw)).settings;
    }
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      return hydrateState(JSON.parse(legacyRaw)).settings;
    }
  } catch {
    // ignore
  }
  return DEFAULT_SETTINGS;
}

export async function loadPersistedState(): Promise<{ state: PersistedState; migratedFromV3: boolean }> {
  const fromIdb = await idbGet<PersistedState>(STATE_KEY);
  if (fromIdb) {
    return { state: hydrateState(fromIdb), migratedFromV3: false };
  }

  try {
    const fallbackRaw = localStorage.getItem(FALLBACK_STATE_KEY);
    if (fallbackRaw) {
      return { state: hydrateState(JSON.parse(fallbackRaw)), migratedFromV3: false };
    }
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const migrated = hydrateState(JSON.parse(legacyRaw));
      await idbSet(STATE_KEY, migrated);
      return { state: migrated, migratedFromV3: true };
    }
  } catch {
    // ignore
  }

  return { state: hydrateState(null), migratedFromV3: false };
}

export async function savePersistedState(
  progress: Record<string, ProgressRecord>,
  customItems: LexisItem[],
  settings: AppSettings
): Promise<void> {
  const payload: PersistedState = {
    schemaVersion: 4,
    progress,
    customItems,
    settings: { ...settings, updatedAt: new Date().toISOString() },
    updatedAt: new Date().toISOString(),
  };

  try {
    localStorage.setItem(SETTINGS_BOOT_KEY, JSON.stringify(payload.settings));
  } catch {
    // ignore
  }

  const saved = await idbSet(STATE_KEY, payload);
  if (!saved) {
    try {
      localStorage.setItem(FALLBACK_STATE_KEY, JSON.stringify(payload));
    } catch {
      // ignore quota errors
    }
  }
}
