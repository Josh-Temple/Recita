import { normalizeDirection, normalizeProgressMap } from './language';
import type { AppSettings, LexisItem, ProgressRecord, SavedImmersionDoc } from './types';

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
  savedImmersion: SavedImmersionDoc[];
  settings: AppSettings;
  updatedAt: string;
}

export const DEFAULT_AUTO_SPEAK_MODES = {
  vocab: false,
  cloze: false,
  pattern: false,
  echo: true,
  shadow: true,
  rsvp: false,
};

export const DEFAULT_SETTINGS: AppSettings = {
  language: 'en',
  learningMode: 'vocab',
  judgeMode: 'self',
  scale: '4',
  direction: 'target-ja',
  sessionSize: 20,
  dailyNewLimit: 15,
  speechRate: 1.0,
  echoHideJa: true,
  autoSpeakOnReveal: false,
  autoSpeakModes: { ...DEFAULT_AUTO_SPEAK_MODES },
  voiceNameEn: '',
  voiceNameZh: '',
  shadowShowScript: true,
  showLatencyFeedback: true,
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

function hydrateSettings(rawSettings: Partial<AppSettings> | undefined): AppSettings {
  const src = rawSettings || {};
  const mergedModes = {
    ...DEFAULT_AUTO_SPEAK_MODES,
    ...(src.autoSpeakModes || {}),
  };
  if (src.autoSpeakModes === undefined && typeof src.autoSpeakOnPrompt === 'boolean') {
    mergedModes.echo = src.autoSpeakOnPrompt;
    mergedModes.shadow = src.autoSpeakOnPrompt;
  }
  const { autoSpeakOnPrompt: _legacy, ...rest } = src;
  return {
    ...DEFAULT_SETTINGS,
    ...rest,
    autoSpeakModes: mergedModes,
    language: src.language === 'zh' ? 'zh' : 'en',
    direction: normalizeDirection(src.direction),
  };
}

function hydrateState(raw: Partial<PersistedState> | null): PersistedState {
  const customItems = Array.isArray(raw?.customItems)
    ? raw.customItems.map((it) => ({
        ...it,
        lang: it.lang === 'zh' ? ('zh' as const) : ('en' as const),
      }))
    : [];
  const savedImmersion = Array.isArray(raw?.savedImmersion)
    ? raw.savedImmersion.filter((d): d is SavedImmersionDoc => Boolean(d && d.id && d.rawText))
    : [];
  return {
    schemaVersion: 6,
    progress: normalizeProgressMap(raw?.progress || {}),
    customItems,
    savedImmersion,
    settings: hydrateSettings(raw?.settings),
    updatedAt: raw?.updatedAt || new Date().toISOString(),
  };
}

export function loadBootSettingsSync(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_BOOT_KEY);
    if (raw) {
      return hydrateSettings(JSON.parse(raw) as Partial<AppSettings>);
    }
  } catch {
    // ignore
  }
  return DEFAULT_SETTINGS;
}

export async function loadPersistedState(): Promise<{
  state: PersistedState;
  migratedFromV3: boolean;
}> {
  const existingIdb = await idbGet<PersistedState>(STATE_KEY);
  let fallbackParsed: Partial<PersistedState> | null = null;
  try {
    const fallbackRaw = localStorage.getItem(FALLBACK_STATE_KEY);
    if (fallbackRaw) fallbackParsed = JSON.parse(fallbackRaw) as Partial<PersistedState>;
  } catch {
    // ignore
  }

  // Reconcile IDB vs fallback by updatedAt to prevent split-brain
  if (existingIdb && fallbackParsed) {
    const idbTs = Date.parse(existingIdb.updatedAt || '') || 0;
    const fbTs = Date.parse(fallbackParsed.updatedAt || '') || 0;
    const winner = fbTs > idbTs ? fallbackParsed : existingIdb;
    return { state: hydrateState(winner), migratedFromV3: false };
  }
  if (existingIdb) {
    return { state: hydrateState(existingIdb), migratedFromV3: false };
  }
  if (fallbackParsed) {
    return { state: hydrateState(fallbackParsed), migratedFromV3: false };
  }

  try {
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw) as Partial<PersistedState>;
      const migrated = hydrateState(parsed);
      await idbSet(STATE_KEY, migrated);
      try {
        localStorage.setItem(SETTINGS_BOOT_KEY, JSON.stringify(migrated.settings));
      } catch {
        // ignore
      }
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
  settings: AppSettings,
  savedImmersion: SavedImmersionDoc[] = []
): Promise<void> {
  const now = new Date().toISOString();
  const payload: PersistedState = {
    schemaVersion: 6,
    progress,
    customItems,
    savedImmersion,
    settings: { ...settings, updatedAt: now },
    updatedAt: now,
  };
  const savedToIdb = await idbSet(STATE_KEY, payload);
  if (savedToIdb) {
    try {
      localStorage.removeItem(FALLBACK_STATE_KEY);
    } catch {
      // ignore
    }
  } else {
    try {
      localStorage.setItem(FALLBACK_STATE_KEY, JSON.stringify(payload));
    } catch {
      // ignore quota errors
    }
  }
  try {
    localStorage.setItem(SETTINGS_BOOT_KEY, JSON.stringify(payload.settings));
  } catch {
    // ignore
  }
}
