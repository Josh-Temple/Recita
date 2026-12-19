import test from 'node:test';
import assert from 'node:assert/strict';

const INTERVAL_DAYS = [0, 1, 3, 7, 14, 30];

function computeNext(prev, rating) {
  const base = prev ?? { intervalStep: 0, lapses: 0, reps: 0, streak: 0 };
  if (rating === 'again') return { intervalStep: 0, lapses: base.lapses + 1, reps: base.reps + 1, streak: 0, reinsertOffset: 2 };
  if (rating === 'hard') return { intervalStep: Math.max(0, base.intervalStep), lapses: base.lapses + 1, reps: base.reps + 1, streak: 0, reinsertOffset: 4 };
  if (rating === 'good') return { intervalStep: Math.min(INTERVAL_DAYS.length - 1, base.intervalStep + 1), lapses: base.lapses, reps: base.reps + 1, streak: base.streak + 1, reinsertOffset: null };
  return { intervalStep: Math.min(INTERVAL_DAYS.length - 1, base.intervalStep + 2), lapses: base.lapses, reps: base.reps + 1, streak: base.streak + 1, reinsertOffset: null };
}

test('staircase SRS advances on good/easy and resets with reinsert on again', () => {
  const g1 = computeNext(undefined, 'good');
  assert.equal(g1.intervalStep, 1);
  assert.equal(g1.reinsertOffset, null);

  const e2 = computeNext(g1, 'easy');
  assert.equal(e2.intervalStep, 3);

  const a3 = computeNext(e2, 'again');
  assert.equal(a3.intervalStep, 0);
  assert.equal(a3.lapses, 1);
  assert.equal(a3.reinsertOffset, 2);
});
