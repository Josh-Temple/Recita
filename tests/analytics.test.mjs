import test from 'node:test';
import assert from 'node:assert/strict';

function computeMedian(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? Math.round(sorted[mid])
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function classifyBand(record) {
  if (!record) return 'unseen';
  const step = record.intervalStep ?? 0;
  if (step <= 1) return 'learning';
  if (step <= 3) return 'consolidating';
  return 'mastered';
}

test('Analytics median handles odd, even, and empty arrays', () => {
  assert.equal(computeMedian([]), 0);
  assert.equal(computeMedian([1200, 4000, 1800]), 1800);
  assert.equal(computeMedian([1000, 2000, 3000, 5000]), 2500);
});

test('Mastery bands map intervalStep into unseen/learning/consolidating/mastered', () => {
  assert.equal(classifyBand(undefined), 'unseen');
  assert.equal(classifyBand({ intervalStep: 0 }), 'learning');
  assert.equal(classifyBand({ intervalStep: 1 }), 'learning');
  assert.equal(classifyBand({ intervalStep: 2 }), 'consolidating');
  assert.equal(classifyBand({ intervalStep: 3 }), 'consolidating');
  assert.equal(classifyBand({ intervalStep: 4 }), 'mastered');
});
