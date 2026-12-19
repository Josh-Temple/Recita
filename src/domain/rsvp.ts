import type { LanguageId } from './types';

const BREAK_AFTER_EN = new Set([',', ';', ':', '—', '–', '.', '!', '?']);
const BREAK_BEFORE_EN = new Set([
  'that', 'which', 'who', 'where', 'when', 'while', 'although', 'because',
  'after', 'before', 'during', 'despite', 'following', 'pending', 'to',
  'for', 'with', 'from', 'in', 'on', 'by',
]);

const ZH_SPLIT_AFTER = new Set(['的', '了', '着', '过', '吗', '呢', '吧', '啊', '呀', '地', '得']);
const ZH_SPLIT_BEFORE = new Set(['在', '把', '被', '给', '和', '与', '而', '但', '却', '就', '都', '也', '并', '且', '从', '向', '对']);

function chunkChinese(text: string): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];

  // First split by Chinese/Latin punctuation keeping natural clauses
  const clauses = cleaned
    .split(/([，。、；：！？（）“”《》,\.;:!\?\s]+)/)
    .filter((s) => s && !/^\s+$/.test(s));

  const chunks: string[] = [];
  for (const part of clauses) {
    if (/^[，。、；：！？（）“”《》,\.;:!\?]+$/.test(part)) {
      if (chunks.length) chunks[chunks.length - 1] += part;
      continue;
    }
    const chars = Array.from(part);
    if (chars.length <= 4) {
      chunks.push(part);
      continue;
    }
    let buf = '';
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i];
      if (buf.length >= 2 && ZH_SPLIT_BEFORE.has(ch)) {
        chunks.push(buf);
        buf = ch;
        continue;
      }
      buf += ch;
      if (buf.length >= 4 || (buf.length >= 2 && ZH_SPLIT_AFTER.has(ch))) {
        chunks.push(buf);
        buf = '';
      }
    }
    if (buf) {
      if (buf.length === 1 && chunks.length && chunks[chunks.length - 1].length <= 4) {
        chunks[chunks.length - 1] += buf;
      } else {
        chunks.push(buf);
      }
    }
  }
  return chunks.filter(Boolean);
}

export function chunkSentence(text: string, lang: LanguageId = 'en'): string[] {
  if (lang === 'zh' || /[\u4e00-\u9fff]/.test(text)) {
    return chunkChinese(text);
  }

  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 3) return words.length ? [words.join(' ')] : [];

  const chunks: string[] = [];
  let buf: string[] = [];

  for (const w of words) {
    const lower = w.toLowerCase().replace(/[^a-z]/g, '');
    if (buf.length >= 2 && BREAK_BEFORE_EN.has(lower)) {
      chunks.push(buf.join(' '));
      buf = [w];
      continue;
    }
    buf.push(w);
    const endsPunct = BREAK_AFTER_EN.has(w.slice(-1));
    if (buf.length >= 3 || (endsPunct && buf.length >= 2)) {
      chunks.push(buf.join(' '));
      buf = [];
    }
  }
  if (buf.length) chunks.push(buf.join(' '));
  return chunks;
}
