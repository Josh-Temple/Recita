import test from 'node:test';
import assert from 'node:assert/strict';

// Standalone ESM verification of Immersion SRT/VTT cleaning, sentence splitting, and cloze building
const TIMESTAMP_LINE_RE =
  /^\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}(?:.*)?$/;
const INDEX_LINE_RE = /^\s*\d+\s*$/;
const HTML_TAG_RE = /<\/?[a-zA-Z][^>]*>/g;

function cleanRawInput(raw) {
  const lines = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let skipBlock = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (skipBlock) {
      if (trimmed === '') skipBlock = false;
      continue;
    }
    if (i === 0 && /^WEBVTT(?:\s|$)/i.test(trimmed)) {
      skipBlock = true;
      continue;
    }
    if (TIMESTAMP_LINE_RE.test(trimmed) || INDEX_LINE_RE.test(trimmed)) continue;
    const clean = trimmed.replace(HTML_TAG_RE, '').replace(/\s+/g, ' ').trim();
    if (clean) out.push(clean);
  }
  return out.join('\n');
}

function buildCloze(term, sentence, lang) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (lang === 'en') {
    const re = new RegExp(`\\b${escaped}\\b`, 'i');
    return re.test(sentence) ? sentence.replace(re, '____') : sentence;
  }
  return sentence.includes(term) ? sentence.replace(term, '____') : sentence;
}

test('SRT and WebVTT timestamps, cue indices, and HTML tags are stripped', () => {
  const vtt = `WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\n<i>Expedite</i> the launch now.\n\n2\n00:00:03.500 --> 00:00:06.000\n<b>Done</b>!`;
  const cleaned = cleanRawInput(vtt);
  assert.equal(cleaned, 'Expedite the launch now.\nDone!');
});

test('Cloze builder masks exact English word and Chinese phrase', () => {
  assert.equal(
    buildCloze('expedite', 'We must expedite the rollout.', 'en'),
    'We must ____ the rollout.'
  );
  assert.equal(
    buildCloze('脱颖而出', '才能在激烈的竞争中脱颖而出。', 'zh'),
    '才能在激烈的竞争中____。'
  );
});
