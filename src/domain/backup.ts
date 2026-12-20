import { normalizeProgressMap } from './language';
import type { AppSettings, LexisItem, ProgressRecord, SavedImmersionDoc } from './types';

export interface LexisBackup {
  schemaVersion: number;
  exportedAt: string;
  progress: Record<string, ProgressRecord>;
  customItems: LexisItem[];
  savedImmersion?: SavedImmersionDoc[];
  settings?: Partial<AppSettings>;
}

export function buildBackupJson(
  progress: Record<string, ProgressRecord>,
  customItems: LexisItem[],
  settings: AppSettings,
  savedImmersion: SavedImmersionDoc[] = []
): string {
  const payload: LexisBackup = {
    schemaVersion: 6,
    exportedAt: new Date().toISOString(),
    progress: normalizeProgressMap(progress),
    customItems,
    savedImmersion,
    settings,
  };
  return JSON.stringify(payload, null, 2);
}

export function parseBackupJson(raw: string): LexisBackup | null {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const progress = normalizeProgressMap(
      parsed.progress && typeof parsed.progress === 'object' ? parsed.progress : {}
    );
    const customItems = Array.isArray(parsed.customItems)
      ? parsed.customItems
          .filter((it: unknown): it is LexisItem =>
            Boolean(it && typeof it === 'object' && (it as LexisItem).id && (it as LexisItem).headword)
          )
          .map((it: LexisItem) => ({
            ...it,
            lang: it.lang === 'zh' ? ('zh' as const) : ('en' as const),
          }))
      : [];
    const savedImmersion = Array.isArray(parsed.savedImmersion)
      ? parsed.savedImmersion
          .filter((doc: unknown): doc is SavedImmersionDoc =>
            Boolean(
              doc &&
                typeof doc === 'object' &&
                (doc as SavedImmersionDoc).id &&
                (doc as SavedImmersionDoc).rawText
            )
          )
          .map((doc: SavedImmersionDoc) => ({
            ...doc,
            lang: doc.lang === 'zh' ? ('zh' as const) : ('en' as const),
          }))
      : [];
    const settings = parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : undefined;
    return {
      schemaVersion: Number(parsed.schemaVersion) || 1,
      exportedAt: String(parsed.exportedAt || ''),
      progress,
      customItems,
      savedImmersion,
      settings,
    };
  } catch {
    return null;
  }
}
