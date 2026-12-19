import test from 'node:test';
import assert from 'node:assert/strict';

function chunkChinese(text) {
  const clauses = text
    .trim()
    .split(/([，。、；：！？,\.;:!\?\s]+)/)
    .filter((s) => s && !/^\s+$/.test(s));
  const chunks = [];
  for (const part of clauses) {
    if (/^[，。、；：！？,\.;:!\?]+$/.test(part)) {
      if (chunks.length) chunks[chunks.length - 1] += part;
      continue;
    }
    const chars = Array.from(part);
    for (let i = 0; i < chars.length; i += 3) {
      chunks.push(chars.slice(i, i + 3).join(''));
    }
  }
  return chunks;
}

test('Chinese sentence chunker produces multi-chunk non-empty output without spaces', () => {
  const chunks = chunkChinese('在做出最终决定前，我们必须权衡利弊。');
  assert.ok(chunks.length >= 3, `expected >=3 chunks, got ${chunks.length}`);
  assert.equal(chunks.join(''), '在做出最终决定前，我们必须权衡利弊。');
});
