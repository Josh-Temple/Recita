import { chunkSentence } from './rsvp';
import type { LanguageId } from './types';

export interface PatternTile {
  id: number;
  text: string;
}

export interface PatternPuzzle {
  target: string;
  chunks: string[];
  shuffled: PatternTile[];
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function buildPatternPuzzle(sentence: string, lang: LanguageId, seed: string): PatternPuzzle {
  const target = sentence.trim();
  let chunks = chunkSentence(target, lang);

  // Merge excess chunks down to at most 7 tap-friendly tiles for mobile speed
  while (chunks.length > 7) {
    const merged: string[] = [];
    for (let i = 0; i < chunks.length; i += 2) {
      if (i + 1 < chunks.length) {
        merged.push(lang === 'zh' ? `${chunks[i]}${chunks[i + 1]}` : `${chunks[i]} ${chunks[i + 1]}`);
      } else {
        merged.push(chunks[i]);
      }
    }
    chunks = merged;
  }

  const tiles: PatternTile[] = chunks.map((text, id) => ({ id, text }));
  const shuffled = [...tiles];

  let state = hashSeed(`${seed}:${target}`);
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  // Guarantee shuffled order differs from target order when >= 2 tiles
  if (shuffled.length >= 2 && shuffled.every((t, idx) => t.id === idx)) {
    [shuffled[0], shuffled[1]] = [shuffled[1], shuffled[0]];
  }

  return { target, chunks, shuffled };
}

export function isPatternExactMatch(selected: PatternTile[], chunks: string[]): boolean {
  if (selected.length !== chunks.length) return false;
  return selected.every((tile, idx) => tile.text === chunks[idx]);
}
