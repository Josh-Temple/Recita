import { getProgressForItem } from './language';
import { getWeakReason } from './scheduler';
import type { LanguageId, LexisItem, ProgressRecord } from './types';

export type ImmersionStatus = 'mastered' | 'weak' | 'learning' | 'unseen';

export interface ImmersionToken {
  text: string;
  isWord: boolean;
  normalized: string;
  status: ImmersionStatus;
  item?: LexisItem;
}

export interface ImmersionSentence {
  index: number;
  text: string;
  tokens: ImmersionToken[];
}

export interface ImmersionStats {
  totalTokens: number;
  knownCount: number;
  masteredCount: number;
  learningCount: number;
  weakCount: number;
  unseenCount: number;
  /** Encountered coverage (mastered + learning + weak) */
  coveragePct: number;
  /** Strict SLA known coverage (mastered + learning, excluding weak; floored to 1 decimal) */
  strictCoveragePct: number;
}

export interface ImmersionAnalysis {
  cleanedText: string;
  sentences: ImmersionSentence[];
  stats: ImmersionStats;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;
const EN_WORD_RE = /[A-Za-z]/;
const TIMESTAMP_LINE_RE =
  /^\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}(?:.*)?$/;
const INDEX_LINE_RE = /^\s*\d+\s*$/;
const HTML_TAG_RE = /<\/?[a-zA-Z][^>]*>/g;
const VTT_INLINE_TS_RE = /<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}>/g;

const EN_ABBREVIATIONS = [
  'Mr.', 'Mrs.', 'Ms.', 'Dr.', 'Prof.', 'Jr.', 'Sr.', 'St.',
  'vs.', 'e.g.', 'i.e.', 'etc.', 'U.S.', 'U.K.',
];

const DOT_PLACEHOLDER = '\uE000';

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hashString(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function cleanRawInput(raw: string): string {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const cleanedLines: string[] = [];

  let skippingVttBlock = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();

    if (skippingVttBlock) {
      if (trimmed === '') skippingVttBlock = false;
      continue;
    }

    if (i === 0 && /^WEBVTT(?:\s|$)/i.test(trimmed)) {
      skippingVttBlock = true;
      continue;
    }
    if (/^(NOTE|STYLE|REGION)(?:\s|$)/.test(trimmed)) {
      skippingVttBlock = true;
      continue;
    }

    if (TIMESTAMP_LINE_RE.test(trimmed)) continue;
    if (INDEX_LINE_RE.test(trimmed)) continue;

    const withoutTags = decodeHtmlEntities(
      trimmed.replace(VTT_INLINE_TS_RE, '').replace(HTML_TAG_RE, '')
    )
      .replace(/[ \t]+/g, ' ')
      .trim();

    if (withoutTags === '') {
      if (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] !== '') {
        cleanedLines.push('');
      }
      continue;
    }

    cleanedLines.push(withoutTags);
  }

  while (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] === '') {
    cleanedLines.pop();
  }

  return cleanedLines.join('\n');
}

export function splitSentences(text: string, lang: LanguageId): string[] {
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  if (lang === 'zh') {
    const sentences: string[] = [];
    for (const line of normalized.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/(?<=[。！？][”’」』）)]*)\s*/);
      for (const part of parts) {
        const s = part.trim();
        if (s) sentences.push(s);
      }
    }
    return sentences;
  }

  let protectedText = normalized;
  for (const abbr of EN_ABBREVIATIONS) {
    protectedText = protectedText.replace(
      new RegExp(`\\b${escapeRegExp(abbr)}`, 'gi'),
      (match) => match.replace(/\./g, DOT_PLACEHOLDER)
    );
  }
  protectedText = protectedText.replace(/(\d)\.(\d)/g, `$1${DOT_PLACEHOLDER}$2`);

  const sentences: string[] = [];
  for (const line of protectedText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/(?<=[.!?]+["'”’)\]]*)\s+/);
    for (const part of parts) {
      const restored = part.replace(new RegExp(DOT_PLACEHOLDER, 'g'), '.').replace(/\s+/g, ' ').trim();
      if (restored) sentences.push(restored);
    }
  }
  return sentences;
}

function classifyStatus(
  item: LexisItem | undefined,
  lang: LanguageId,
  progress: Record<string, ProgressRecord>,
  slowThresholdMs: number
): ImmersionStatus {
  if (!item) return 'unseen';
  const rec = getProgressForItem(progress, item.lang || lang, item.id);
  if (!rec || rec.reps <= 0) return 'unseen';
  if (getWeakReason(rec, slowThresholdMs) !== null) return 'weak';
  if (rec.intervalStep >= 3 && rec.streak >= 2) return 'mastered';
  return 'learning';
}

function generateEnglishCandidates(word: string): string[] {
  const lower = word.toLowerCase();
  const base = lower.replace(/['’]s$/, '');
  const out = new Set<string>([lower, base]);

  if (base.length > 3) {
    if (base.endsWith('ies')) out.add(`${base.slice(0, -3)}y`);
    if (base.endsWith('ves')) {
      out.add(`${base.slice(0, -3)}f`);
      out.add(`${base.slice(0, -3)}fe`);
    }
    if (base.endsWith('es')) out.add(base.slice(0, -2));
    if (base.endsWith('s') && !base.endsWith('ss')) out.add(base.slice(0, -1));
    if (base.endsWith('ied')) out.add(`${base.slice(0, -3)}y`);
    if (base.endsWith('ed')) {
      const stem = base.slice(0, -2);
      out.add(stem);
      out.add(base.slice(0, -1));
      if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
        out.add(stem.slice(0, -1));
      }
    }
    if (base.endsWith('ing') && base.length > 4) {
      const stem = base.slice(0, -3);
      out.add(stem);
      out.add(`${stem}e`);
      if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
        out.add(stem.slice(0, -1));
      }
    }
  }
  return Array.from(out);
}

function tokenizeEnglishSentence(
  sentence: string,
  lookup: Map<string, LexisItem>,
  progress: Record<string, ProgressRecord>,
  slowThresholdMs: number
): ImmersionToken[] {
  const tokens: ImmersionToken[] = [];
  const regex = /([A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*|[^A-Za-z0-9]+)/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(sentence)) !== null) {
    const text = match[0];
    if (!EN_WORD_RE.test(text)) {
      tokens.push({ text, isWord: false, normalized: '', status: 'unseen' });
      continue;
    }

    const candidates = generateEnglishCandidates(text);
    let matchedItem: LexisItem | undefined;
    let matchedKey = text.toLowerCase();

    for (const candidate of candidates) {
      const found = lookup.get(candidate);
      if (found) {
        matchedItem = found;
        matchedKey = candidate;
        break;
      }
    }

    tokens.push({
      text,
      isWord: true,
      normalized: matchedKey,
      status: classifyStatus(matchedItem, 'en', progress, slowThresholdMs),
      item: matchedItem,
    });
  }

  return tokens;
}

function tokenizeChineseSentence(
  sentence: string,
  lookup: Map<string, LexisItem>,
  maxLen: number,
  progress: Record<string, ProgressRecord>,
  slowThresholdMs: number
): ImmersionToken[] {
  const chars = Array.from(sentence);
  const tokens: ImmersionToken[] = [];
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];

    if (CJK_CHAR_RE.test(ch)) {
      let matchedLen = 0;
      let matchedText = '';
      let matchedItem: LexisItem | undefined;
      const limit = Math.min(maxLen, chars.length - i);

      for (let len = limit; len >= 1; len -= 1) {
        const seg = chars.slice(i, i + len).join('');
        const found = lookup.get(seg);
        if (found) {
          matchedLen = len;
          matchedText = seg;
          matchedItem = found;
          break;
        }
      }

      if (matchedLen > 0 && matchedItem) {
        tokens.push({
          text: matchedText,
          isWord: true,
          normalized: matchedText,
          status: classifyStatus(matchedItem, 'zh', progress, slowThresholdMs),
          item: matchedItem,
        });
        i += matchedLen;
        continue;
      }

      tokens.push({ text: ch, isWord: true, normalized: ch, status: 'unseen' });
      i += 1;
      continue;
    }

    if (/[A-Za-z0-9]/.test(ch)) {
      let end = i + 1;
      while (end < chars.length && /[A-Za-z0-9'’]/.test(chars[end])) end += 1;
      const word = chars.slice(i, end).join('');
      const found = lookup.get(word.toLowerCase());
      tokens.push({
        text: word,
        isWord: EN_WORD_RE.test(word),
        normalized: word.toLowerCase(),
        status: classifyStatus(found, 'zh', progress, slowThresholdMs),
        item: found,
      });
      i = end;
      continue;
    }

    let end = i + 1;
    while (end < chars.length && !CJK_CHAR_RE.test(chars[end]) && !/[A-Za-z0-9]/.test(chars[end])) end += 1;
    tokens.push({ text: chars.slice(i, end).join(''), isWord: false, normalized: '', status: 'unseen' });
    i = end;
  }

  return tokens;
}

export function analyzeImmersionText(
  raw: string,
  lang: LanguageId,
  knownItems: LexisItem[],
  progress: Record<string, ProgressRecord>,
  slowThresholdMs = 4000
): ImmersionAnalysis {
  const cleanedText = cleanRawInput(raw);
  const rawSentences = splitSentences(cleanedText, lang);

  const lookup = new Map<string, LexisItem>();
  let zhMaxLen = 2;

  for (const item of knownItems) {
    const hw = item.headword.trim();
    if (!hw) continue;
    if (lang === 'zh') {
      if (!lookup.has(hw)) lookup.set(hw, item);
      const len = Array.from(hw).length;
      if (len > zhMaxLen) zhMaxLen = Math.min(6, len);
      if (EN_WORD_RE.test(hw) && !CJK_CHAR_RE.test(hw)) {
        const lower = hw.toLowerCase();
        if (!lookup.has(lower)) lookup.set(lower, item);
      }
    } else {
      const lower = hw.toLowerCase();
      if (!lookup.has(lower)) lookup.set(lower, item);
    }
  }

  let totalTokens = 0;
  let masteredCount = 0;
  let learningCount = 0;
  let weakCount = 0;
  let unseenCount = 0;

  const sentences: ImmersionSentence[] = rawSentences.map((text, index) => {
    const tokens =
      lang === 'zh'
        ? tokenizeChineseSentence(text, lookup, zhMaxLen, progress, slowThresholdMs)
        : tokenizeEnglishSentence(text, lookup, progress, slowThresholdMs);

    for (const token of tokens) {
      if (!token.isWord) continue;
      totalTokens += 1;
      if (token.status === 'mastered') masteredCount += 1;
      else if (token.status === 'learning') learningCount += 1;
      else if (token.status === 'weak') weakCount += 1;
      else unseenCount += 1;
    }

    return { index, text, tokens };
  });

  const knownCount = masteredCount + learningCount;
  const coveredCount = knownCount + weakCount;
  const coveragePct = totalTokens === 0 ? 0 : Math.floor((coveredCount / totalTokens) * 1000) / 10;
  const strictCoveragePct = totalTokens === 0 ? 0 : Math.floor((knownCount / totalTokens) * 1000) / 10;

  return {
    cleanedText,
    sentences,
    stats: {
      totalTokens,
      knownCount,
      masteredCount,
      learningCount,
      weakCount,
      unseenCount,
      coveragePct,
      strictCoveragePct,
    },
  };
}

export function buildImmersionCard(
  term: string,
  sentence: string,
  lang: LanguageId,
  track: string,
  meaningJa?: string
): LexisItem {
  const cleanTerm = term.trim();
  const cleanSentence = sentence.trim();
  const escaped = escapeRegExp(cleanTerm);

  let cloze = cleanSentence;
  if (cleanTerm && cleanSentence) {
    if (lang === 'en') {
      const boundaryRe = new RegExp(`\\b${escaped}\\b`, 'i');
      cloze = boundaryRe.test(cleanSentence)
        ? cleanSentence.replace(boundaryRe, '____')
        : cleanSentence.replace(new RegExp(escaped, 'i'), '____');
    } else if (cleanSentence.includes(cleanTerm)) {
      cloze = cleanSentence.replace(cleanTerm, '____');
    }
  }

  const kind =
    lang === 'zh' && Array.from(cleanTerm).length >= 4
      ? 'idiom'
      : cleanTerm.includes(' ')
      ? 'phrase'
      : 'word';

  return {
    id: `imm_${lang}_${hashString(cleanTerm.toLowerCase())}`,
    lang,
    track,
    source: 'Immersion',
    kind,
    headword: cleanTerm,
    meaningJa: (meaningJa ?? '').trim(),
    example: cleanSentence || undefined,
    cloze: cloze || undefined,
    clozeAnswer: cleanTerm || undefined,
    tags: ['immersion', lang],
  };
}

export function buildImmersionDeckFromSentences(
  sentences: string[],
  lang: LanguageId,
  track: string
): LexisItem[] {
  const seen = new Set<string>();
  const deck: LexisItem[] = [];

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence || seen.has(sentence)) continue;
    seen.add(sentence);

    deck.push({
      id: `imm_sent_${lang}_${deck.length + 1}_${hashString(sentence)}`,
      lang,
      track,
      source: 'Immersion',
      kind: 'sentence',
      headword: sentence,
      meaningJa: '',
      example: sentence,
      tags: ['immersion', 'sentence', lang],
    });
  }

  return deck;
}

export interface ComprehensibilityBand {
  level: 'optimal' | 'sweet_spot' | 'stretch' | 'overload';
  label: string;
  guidance: string;
}

/**
 * Classifies lexical coverage against SLA comprehensible-input thresholds
 * (Nation 2006; Hu & Nation 2000; Laufer 1989; VanPatten 1990).
 */
export function getComprehensibilityBand(coveragePct: number): ComprehensibilityBand {
  if (coveragePct >= 98) {
    return {
      level: 'optimal',
      label: '自力習得ゾーン (98%+)',
      guidance: '文脈から自然に運用力へ定着する理想的な難易度です（Hu & Nation 98%基準）。',
    };
  }
  if (coveragePct >= 95) {
    return {
      level: 'sweet_spot',
      label: 'i+1 最適ゾーン (95–97%)',
      guidance: '未知語を文脈から推測しつつ吸収できる最適帯です。気になる語だけ1タップ登録を推奨。',
    };
  }
  if (coveragePct >= 90) {
    return {
      level: 'stretch',
      label: '負荷高め (90–94%)',
      guidance: '先に重要な未知語を3〜5語だけSRSカード化してから読むと認知負荷が下がります。',
    };
  }
  return {
    level: 'overload',
    label: '認知負荷過多 (<90%)',
    guidance: '未知語が多く処理負荷が高い状態です（VanPatten）。まず未知語マイニングか0.8x音声で慣らしてください。',
  };
}
