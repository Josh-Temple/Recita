import type { Direction, LanguageId, LexisItem, ProgressRecord } from './types';

export interface TrackMeta {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
}

export interface LanguagePackMeta {
  id: LanguageId;
  label: string;
  shortLabel: string;
  bcp47: string;
  phoneticsLabel: string;
  connectedSpeechLabel: string;
  targetToJaLabel: string;
  jaToTargetLabel: string;
  typePlaceholder: string;
  defaultTrack: string;
  tracks: TrackMeta[];
}

export const LANGUAGE_PACKS: Record<LanguageId, LanguagePackMeta> = {
  en: {
    id: 'en',
    label: 'English',
    shortLabel: 'EN',
    bcp47: 'en-US',
    phoneticsLabel: 'IPA / 強勢',
    connectedSpeechLabel: '音声変化',
    targetToJaLabel: 'EN → JA',
    jaToTargetLabel: 'JA → EN',
    typePlaceholder: '英語を入力して Enter',
    defaultTrack: 'toeic990',
    tracks: [
      { id: 'toeic990', label: 'TOEIC 900+', shortLabel: 'TOEIC', description: '上級ビジネス・高難度語彙 300語' },
      { id: 'drama', label: 'Drama', shortLabel: 'Drama', description: '海外ドラマ口語・音声変化 100語' },
      { id: 'news', label: 'News', shortLabel: 'News', description: '時事・経済・テック英語 100語' },
      { id: 'core', label: 'Core', shortLabel: 'Core', description: 'Parla / Lilt / Recita 統合 226語' },
      { id: 'echoir', label: 'Echoir', shortLabel: 'Echoir', description: '聴解・文脈再構築 156文' },
      { id: 'weak', label: 'Weak', shortLabel: 'Weak', description: '誤答・4秒超の遅延語を集中復習' },
    ],
  },
  zh: {
    id: 'zh',
    label: '中文 (普通话)',
    shortLabel: '中文',
    bcp47: 'zh-CN',
    phoneticsLabel: 'ピンイン / 声調',
    connectedSpeechLabel: '変調・口語音',
    targetToJaLabel: 'ZH → JA',
    jaToTargetLabel: 'JA → ZH',
    typePlaceholder: '中国語（簡体字）を入力して Enter',
    defaultTrack: 'hsk56',
    tracks: [
      { id: 'hsk56', label: 'HSK 5–6 / 実務', shortLabel: 'HSK5-6', description: '上級語彙・成語・ビジネス実務 250語' },
      { id: 'zh_drama', label: 'Drama 口語', shortLabel: 'Drama', description: 'ドラマ口語・変調・儿化 100語' },
      { id: 'zh_news', label: 'News 時事', shortLabel: 'News', description: '経済・AI・国際ニュース語彙 100語' },
      { id: 'zh_echo', label: 'Echo 聴解', shortLabel: 'Echo', description: '聴解・シャドーイング短文 50文' },
      { id: 'weak', label: 'Weak', shortLabel: 'Weak', description: '誤答・4秒超の遅延語を集中復習' },
    ],
  },
};

export const SUPPORTED_LANGUAGES: LanguageId[] = ['en', 'zh'];

const packCache: Partial<Record<LanguageId, LexisItem[]>> = {};

export async function loadLanguageItems(lang: LanguageId): Promise<LexisItem[]> {
  const cached = packCache[lang];
  if (cached) return cached;

  if (lang === 'en') {
    const [tracksMod, coreMod, echoirMod] = await Promise.all([
      import('../data/tracks.json'),
      import('../data/coreAssets.json'),
      import('../data/echoirAssets.json'),
    ]);
    const tracksRaw = tracksMod.default;
    const items: LexisItem[] = [
      ...(tracksRaw.toeic990 as LexisItem[]),
      ...(tracksRaw.drama as LexisItem[]),
      ...(tracksRaw.news as LexisItem[]),
      ...(coreMod.default as LexisItem[]),
      ...(echoirMod.default as LexisItem[]),
    ].map((it) => ({ ...it, lang: 'en' as const }));
    packCache.en = items;
    return items;
  }

  const zhMod = await import('../packs/zh/tracks.json');
  const zhRaw = zhMod.default;
  const items: LexisItem[] = [
    ...(zhRaw.hsk56 as LexisItem[]),
    ...(zhRaw.zh_drama as LexisItem[]),
    ...(zhRaw.zh_news as LexisItem[]),
    ...(zhRaw.zh_echo as LexisItem[]),
  ].map((it) => ({ ...it, lang: 'zh' as const }));
  packCache.zh = items;
  return items;
}

export function makeProgressKey(lang: LanguageId, itemId: string): string {
  if (itemId.startsWith(`${lang}:`)) return itemId;
  return `${lang}:${itemId}`;
}

export function getProgressForItem(
  progress: Record<string, ProgressRecord>,
  lang: LanguageId,
  itemId: string
): ProgressRecord | undefined {
  return progress[makeProgressKey(lang, itemId)] ?? (lang === 'en' ? progress[itemId] : undefined);
}

export function normalizeProgressMap(
  raw: Record<string, ProgressRecord> | undefined
): Record<string, ProgressRecord> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, ProgressRecord> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object') continue;
    const key = k.includes(':') ? k : `en:${k}`;
    out[key] = v;
  }
  return out;
}

export function normalizeDirection(dir: Direction | undefined): 'target-ja' | 'ja-target' {
  if (dir === 'ja-en' || dir === 'ja-target') return 'ja-target';
  return 'target-ja';
}
