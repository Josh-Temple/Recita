import { getProgressForItem } from './language';
import type { LanguageId, LexisItem, ProgressRecord, Rating, SessionCard } from './types';

export const INTERVAL_DAYS = [0, 1, 3, 7, 14, 30] as const;
const DAY_MS = 86_400_000;

export function isDue(record: ProgressRecord | undefined, nowMs = Date.now()): boolean {
  if (!record || !record.dueAt) return false;
  return new Date(record.dueAt).getTime() <= nowMs;
}

export function getWeakReason(
  record: ProgressRecord | undefined,
  slowThresholdMs = 4000
): 'lapse' | 'slow' | 'both' | null {
  if (!record) return null;
  const hasLapse = (record.lapses || 0) >= 1;
  const isSlow = (record.avgResponseMs || 0) >= slowThresholdMs;
  if (hasLapse && isSlow) return 'both';
  if (hasLapse) return 'lapse';
  if (isSlow) return 'slow';
  return null;
}

export function computeNextProgress(
  prev: ProgressRecord | undefined,
  rating: Rating,
  responseMs = 2000,
  slowThresholdMs = 4000,
  nowMs = Date.now()
): { record: ProgressRecord; reinsertOffset: number | null } {
  const nowIso = new Date(nowMs).toISOString();
  const base = prev ?? {
    intervalStep: 0,
    lapses: 0,
    reps: 0,
    streak: 0,
    avgResponseMs: 0,
    slowCount: 0,
    dueAt: nowIso,
    lastRatedAt: nowIso,
    updatedAt: nowIso,
  };

  let intervalStep = base.intervalStep;
  let lapses = base.lapses;
  let streak = base.streak;
  let reinsertOffset: number | null = null;

  if (rating === 'again') {
    intervalStep = 0;
    lapses += 1;
    streak = 0;
    reinsertOffset = 2;
  } else if (rating === 'hard') {
    intervalStep = Math.max(0, base.intervalStep);
    lapses += 1;
    streak = 0;
    reinsertOffset = 4;
  } else if (rating === 'good') {
    intervalStep = Math.min(INTERVAL_DAYS.length - 1, base.intervalStep + 1);
    streak += 1;
  } else {
    intervalStep = Math.min(INTERVAL_DAYS.length - 1, base.intervalStep + 2);
    streak += 1;
  }

  const clampedMs = Math.min(30000, Math.max(200, Math.round(responseMs)));
  const prevAvg = base.avgResponseMs || clampedMs;
  const avgResponseMs = base.reps === 0 ? clampedMs : Math.round(prevAvg * 0.65 + clampedMs * 0.35);
  const slowCount = (base.slowCount || 0) + (clampedMs >= slowThresholdMs ? 1 : 0);

  const days = INTERVAL_DAYS[intervalStep];
  return {
    record: {
      intervalStep,
      lapses,
      reps: base.reps + 1,
      streak,
      avgResponseMs,
      slowCount,
      dueAt: new Date(nowMs + days * DAY_MS).toISOString(),
      lastRatedAt: nowIso,
      updatedAt: nowIso,
    },
    reinsertOffset,
  };
}

export function reinsertCard(
  queue: SessionCard[],
  currentIndex: number,
  itemId: string,
  offset: number
): SessionCard[] {
  const upcoming = queue.slice(currentIndex + 1, currentIndex + 6);
  if (upcoming.some((c) => c.itemId === itemId)) return queue;
  const copy = [...queue];
  const insertAt = Math.min(copy.length, currentIndex + 1 + offset);
  copy.splice(insertAt, 0, { itemId, reinserted: true });
  return copy;
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function buildSessionQueue(
  items: LexisItem[],
  progress: Record<string, ProgressRecord>,
  limit: number,
  nowMs = Date.now(),
  lang: LanguageId = 'en'
): SessionCard[] {
  const getRec = (it: LexisItem) => getProgressForItem(progress, it.lang || lang, it.id);
  const due = shuffle(items.filter((it) => isDue(getRec(it), nowMs)));
  const unseen = shuffle(items.filter((it) => !getRec(it)));
  const later = shuffle(items.filter((it) => getRec(it) && !isDue(getRec(it), nowMs)));
  return [...due, ...unseen, ...later].slice(0, limit).map((it) => ({
    itemId: it.id,
    reinserted: false,
  }));
}
