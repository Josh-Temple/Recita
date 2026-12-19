import { LANGUAGE_PACKS, getProgressForItem } from './language';
import { getWeakReason, isDue } from './scheduler';
import type { LanguageId, LexisItem, ProgressRecord } from './types';

const DAY_MS = 86_400_000;
export const FAST_RESPONSE_THRESHOLD_MS = 2000;

export interface MasteryBands {
  unseen: number;
  learning: number;
  consolidating: number;
  mastered: number;
}

export interface VelocityMetrics {
  avgResponseMs: number;
  medianResponseMs: number;
  fastCount: number;
  mediumCount: number;
  slowCount: number;
}

export interface WeakBreakdown {
  total: number;
  lapseOnly: number;
  slowOnly: number;
  both: number;
}

export interface TrackAnalytics {
  trackId: string;
  label: string;
  total: number;
  seen: number;
  mastered: number;
  weak: number;
  avgResponseMs: number;
}

export interface DailyReviewMetric {
  date: string;
  reviewedCount: number;
  avgResponseMs: number;
}

export interface LanguageAnalytics {
  lang: LanguageId;
  totalItems: number;
  seenCount: number;
  unseenCount: number;
  dueCount: number;
  masteryBands: MasteryBands;
  velocity: VelocityMetrics;
  weakBreakdown: WeakBreakdown;
  trackBreakdown: TrackAnalytics[];
  recent7Days: DailyReviewMetric[];
}

interface TrackAccumulator {
  trackId: string;
  label: string;
  total: number;
  seen: number;
  mastered: number;
  weak: number;
  responseSum: number;
  responseCount: number;
}

interface DayAccumulator {
  date: string;
  reviewedCount: number;
  responseSum: number;
  responseCount: number;
}

function toLocalDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getValidResponseMs(record: ProgressRecord | undefined): number | null {
  if (!record || typeof record.avgResponseMs !== 'number') return null;
  if (!Number.isFinite(record.avgResponseMs) || record.avgResponseMs <= 0) return null;
  return record.avgResponseMs;
}

function computeMean(sum: number, count: number): number {
  return count === 0 ? 0 : Math.round(sum / count);
}

function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return Math.round(sorted[mid]);
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function buildRecent7DayBuckets(nowMs: number): {
  list: DayAccumulator[];
  byDate: Map<string, DayAccumulator>;
} {
  const list: DayAccumulator[] = [];
  const byDate = new Map<string, DayAccumulator>();

  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = toLocalDateKey(nowMs - offset * DAY_MS);
    const bucket: DayAccumulator = {
      date,
      reviewedCount: 0,
      responseSum: 0,
      responseCount: 0,
    };
    list.push(bucket);
    byDate.set(date, bucket);
  }

  return { list, byDate };
}

export function computeLanguageAnalytics(
  lang: LanguageId,
  items: LexisItem[],
  progress: Record<string, ProgressRecord>,
  slowThresholdMs: number,
  nowMs: number = Date.now()
): LanguageAnalytics {
  let seenCount = 0;
  let unseenCount = 0;
  let dueCount = 0;

  const masteryBands: MasteryBands = {
    unseen: 0,
    learning: 0,
    consolidating: 0,
    mastered: 0,
  };

  const responseSamples: number[] = [];
  let responseSum = 0;
  let fastCount = 0;
  let mediumCount = 0;
  let slowCount = 0;

  const weakBreakdown: WeakBreakdown = {
    total: 0,
    lapseOnly: 0,
    slowOnly: 0,
    both: 0,
  };

  const trackMap = new Map<string, TrackAccumulator>();
  for (const track of LANGUAGE_PACKS[lang].tracks) {
    if (track.id === 'weak') continue;
    trackMap.set(track.id, {
      trackId: track.id,
      label: track.label,
      total: 0,
      seen: 0,
      mastered: 0,
      weak: 0,
      responseSum: 0,
      responseCount: 0,
    });
  }

  const { list: dayList, byDate: dayMap } = buildRecent7DayBuckets(nowMs);

  for (const item of items) {
    let trackAcc = trackMap.get(item.track);
    if (!trackAcc) {
      trackAcc = {
        trackId: item.track,
        label: item.track,
        total: 0,
        seen: 0,
        mastered: 0,
        weak: 0,
        responseSum: 0,
        responseCount: 0,
      };
      trackMap.set(item.track, trackAcc);
    }
    trackAcc.total += 1;

    const record = getProgressForItem(progress, item.lang ?? lang, item.id);
    if (!record) {
      unseenCount += 1;
      masteryBands.unseen += 1;
      continue;
    }

    seenCount += 1;
    trackAcc.seen += 1;

    if (isDue(record, nowMs)) {
      dueCount += 1;
    }

    const step = record.intervalStep ?? 0;
    if (step <= 1) {
      masteryBands.learning += 1;
    } else if (step <= 3) {
      masteryBands.consolidating += 1;
    } else {
      masteryBands.mastered += 1;
      trackAcc.mastered += 1;
    }

    const responseMs = getValidResponseMs(record);
    if (responseMs !== null) {
      responseSamples.push(responseMs);
      responseSum += responseMs;
      trackAcc.responseSum += responseMs;
      trackAcc.responseCount += 1;

      if (responseMs >= slowThresholdMs) slowCount += 1;
      else if (responseMs < FAST_RESPONSE_THRESHOLD_MS) fastCount += 1;
      else mediumCount += 1;
    }

    const weakReason = getWeakReason(record, slowThresholdMs);
    if (weakReason !== null) {
      weakBreakdown.total += 1;
      trackAcc.weak += 1;
      if (weakReason === 'lapse') weakBreakdown.lapseOnly += 1;
      else if (weakReason === 'slow') weakBreakdown.slowOnly += 1;
      else weakBreakdown.both += 1;
    }

    if (record.lastRatedAt) {
      const ratedMs = Date.parse(record.lastRatedAt);
      if (Number.isFinite(ratedMs)) {
        const dayAcc = dayMap.get(toLocalDateKey(ratedMs));
        if (dayAcc) {
          dayAcc.reviewedCount += 1;
          if (responseMs !== null) {
            dayAcc.responseSum += responseMs;
            dayAcc.responseCount += 1;
          }
        }
      }
    }
  }

  return {
    lang,
    totalItems: items.length,
    seenCount,
    unseenCount,
    dueCount,
    masteryBands,
    velocity: {
      avgResponseMs: computeMean(responseSum, responseSamples.length),
      medianResponseMs: computeMedian(responseSamples),
      fastCount,
      mediumCount,
      slowCount,
    },
    weakBreakdown,
    trackBreakdown: Array.from(trackMap.values()).map((acc) => ({
      trackId: acc.trackId,
      label: acc.label,
      total: acc.total,
      seen: acc.seen,
      mastered: acc.mastered,
      weak: acc.weak,
      avgResponseMs: computeMean(acc.responseSum, acc.responseCount),
    })),
    recent7Days: dayList.map((day) => ({
      date: day.date,
      reviewedCount: day.reviewedCount,
      avgResponseMs: computeMean(day.responseSum, day.responseCount),
    })),
  };
}
