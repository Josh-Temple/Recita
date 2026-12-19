import { normalizeProgressMap } from './language';
import type { AppSettings, LexisItem, ProgressRecord } from './types';

export interface LexisBackup {
  schemaVersion: number;
  exportedAt: string;
  progress: Record<string, ProgressRecord>;
  customItems: LexisItem[];
  settings?: Partial<AppSettings>;
}

export function buildBackupJson(
  progress: Record<string, ProgressRecord>,
  customItems: LexisItem[],
  settings: AppSettings
): string {
  const payload: LexisBackup = {
    schemaVersion: 4,
    exportedAt: new Date().toISOString(),
    progress: normalizeProgressMap(progress),
    customItems,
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
    const settings = parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : undefined;
    return {
      schemaVersion: Number(parsed.schemaVersion) || 1,
      exportedAt: String(parsed.exportedAt || ''),
      progress,
      customItems,
      settings,
    };
  } catch {
    return null;
  }
}
