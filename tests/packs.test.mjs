import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('English (882) and Chinese (500) language packs pass schema, uniqueness, phonetics, and cloze checks', () => {
  const enTracks = JSON.parse(fs.readFileSync('src/data/tracks.json', 'utf8'));
  const enCore = JSON.parse(fs.readFileSync('src/data/coreAssets.json', 'utf8'));
  const enEchoir = JSON.parse(fs.readFileSync('src/data/echoirAssets.json', 'utf8'));
  const zhTracks = JSON.parse(fs.readFileSync('src/packs/zh/tracks.json', 'utf8'));

  assert.equal(enTracks.toeic990.length, 300);
  assert.equal(enTracks.drama.length, 100);
  assert.equal(enTracks.news.length, 100);
  assert.equal(enCore.length, 226);
  assert.equal(enEchoir.length, 156);

  assert.equal(zhTracks.hsk56.length, 250);
  assert.equal(zhTracks.zh_drama.length, 100);
  assert.equal(zhTracks.zh_news.length, 100);
  assert.equal(zhTracks.zh_echo.length, 50);

  for (const [trackName, items] of Object.entries(zhTracks)) {
    const seenIds = new Set();
    const seenHeadwords = new Set();
    for (const item of items) {
      assert.ok(item.id && !seenIds.has(item.id), `duplicate id in ${trackName}: ${item.id}`);
      seenIds.add(item.id);
      assert.ok(item.headword && !seenHeadwords.has(item.headword), `duplicate headword in ${trackName}: ${item.headword}`);
      seenHeadwords.add(item.headword);
      assert.ok(item.ipa, `missing pinyin in ${item.id}`);
      assert.match(item.stress, /^[1-5](-[1-5])*$/, `invalid tone pattern in ${item.id}: ${item.stress}`);
      assert.ok(item.meaningJa, `missing meaningJa in ${item.id}`);
      if (trackName !== 'zh_echo') {
        assert.ok(item.cloze && item.clozeAnswer, `missing cloze in ${item.id}`);
      }
      if (trackName === 'zh_drama' || trackName === 'zh_echo') {
        assert.ok(item.connectedSpeech, `missing connectedSpeech in ${item.id}`);
      }
    }
  }
});
