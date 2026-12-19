import test from 'node:test';
import assert from 'node:assert/strict';

const INTERVAL_DAYS = [0, 1, 3, 7, 14, 30];

function computeNext(prev, rating, responseMs = 2000, slowThresholdMs = 4000) {
  const base = prev ?? { intervalStep: 0, lapses: 0, reps: 0, streak: 0, avgResponseMs: 0, slowCount: 0 };
  const clampedMs = Math.min(30000, Math.max(200, Math.round(responseMs)));
  const avgResponseMs = base.reps === 0 ? clampedMs : Math.round(base.avgResponseMs * 0.65 + clampedMs * 0.35);
  const slowCount = base.slowCount + (clampedMs >= slowThresholdMs ? 1 : 0);
  if (rating === 'again') return { intervalStep: 0, lapses: base.lapses + 1, reps: base.reps + 1, streak: 0, avgResponseMs, slowCount, reinsertOffset: 2 };
  if (rating === 'hard') return { intervalStep: Math.max(0, base.intervalStep), lapses: base.lapses + 1, reps: base.reps + 1, streak: 0, avgResponseMs, slowCount, reinsertOffset: 4 };
  if (rating === 'good') return { intervalStep: Math.min(INTERVAL_DAYS.length - 1, base.intervalStep + 1), lapses: base.lapses, reps: base.reps + 1, streak: base.streak + 1, avgResponseMs, slowCount, reinsertOffset: null };
  return { intervalStep: Math.min(INTERVAL_DAYS.length - 1, base.intervalStep + 2), lapses: base.lapses, reps: base.reps + 1, streak: base.streak + 1, avgResponseMs, slowCount, reinsertOffset: null };
}

function getWeakReason(rec, threshold = 4000) {
  if (!rec) return null;
  const l = rec.lapses >= 1;
  const s = rec.avgResponseMs >= threshold;
  return l && s ? 'both' : l ? 'lapse' : s ? 'slow' : null;
}

test('staircase SRS advances on good/easy and resets with reinsert on again', () => {
  const g1 = computeNext(undefined, 'good', 1800);
  assert.equal(g1.intervalStep, 1);
  assert.equal(g1.reinsertOffset, null);
  assert.equal(getWeakReason(g1), null);

  const e2 = computeNext(g1, 'easy', 1500);
  assert.equal(e2.intervalStep, 3);

  const a3 = computeNext(e2, 'again', 5200);
  assert.equal(a3.intervalStep, 0);
  assert.equal(a3.lapses, 1);
  assert.equal(a3.reinsertOffset, 2);
});

test('slow response (>=4s) automatically flags card as weak even on good rating', () => {
  const slowGood = computeNext(undefined, 'good', 4800, 4000);
  assert.equal(slowGood.lapses, 0);
  assert.equal(slowGood.slowCount, 1);
  assert.equal(getWeakReason(slowGood, 4000), 'slow');
});
