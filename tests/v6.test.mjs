import test from 'node:test';
import assert from 'node:assert/strict';

function getComprehensibilityLevel(pct) {
  if (pct >= 98) return 'optimal';
  if (pct >= 95) return 'sweet_spot';
  if (pct >= 90) return 'stretch';
  return 'overload';
}

function getLatencyBand(ms, slowThresholdMs = 4000) {
  if (ms < 2000) return 'reflex';
  if (ms < slowThresholdMs) return 'deliberate';
  return 'slow';
}

function strictCoverageFloor(knownCount, totalTokens) {
  return totalTokens === 0 ? 0 : Math.floor((knownCount / totalTokens) * 1000) / 10;
}

function capQueueNoPrematureAhead(due, unseen, later, limit, maxNew, allowAhead = false) {
  const cappedUnseen = typeof maxNew === 'number' && maxNew >= 0 ? unseen.slice(0, maxNew) : unseen;
  const pool = [...due, ...cappedUnseen, ...(allowAhead ? later : [])];
  return pool.slice(0, limit);
}

test('SLA comprehensibility bands enforce strict Nation 95% and 98% thresholds without rounding up', () => {
  assert.equal(strictCoverageFloor(945, 1000), 94.5);
  assert.equal(getComprehensibilityLevel(strictCoverageFloor(945, 1000)), 'stretch');
  assert.equal(getComprehensibilityLevel(strictCoverageFloor(950, 1000)), 'sweet_spot');
  assert.equal(getComprehensibilityLevel(strictCoverageFloor(979, 1000)), 'sweet_spot');
  assert.equal(getComprehensibilityLevel(strictCoverageFloor(980, 1000)), 'optimal');
});

test('Retrieval latency bands classify sub-2s reflex vs deliberate vs slow', () => {
  assert.equal(getLatencyBand(1200, 4000), 'reflex');
  assert.equal(getLatencyBand(2500, 4000), 'deliberate');
  assert.equal(getLatencyBand(4000, 4000), 'slow');
  assert.equal(getLatencyBand(3100, 3000), 'slow');
});

test('Daily new cap limits unseen cards and excludes non-due later cards unless allowAhead is true', () => {
  assert.deepEqual(
    capQueueNoPrematureAhead(['d1'], ['u1', 'u2', 'u3'], ['l1', 'l2'], 10, 1, false),
    ['d1', 'u1']
  );
  assert.deepEqual(
    capQueueNoPrematureAhead(['d1'], ['u1', 'u2', 'u3'], ['l1', 'l2'], 10, 1, true),
    ['d1', 'u1', 'l1', 'l2']
  );
});
