import type { LanguageId, LexisItem } from './types';

export function parseImportText(
  raw: string,
  defaultTrack: LexisItem['track'],
  defaultLang: LanguageId = 'en'
): LexisItem[] {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out: LexisItem[] = [];
  for (const line of lines) {
    if (line.startsWith('{')) {
      try {
        const obj = JSON.parse(line);
        if (!obj.headword) continue;
        const lang: LanguageId = obj.lang === 'zh' ? 'zh' : obj.lang === 'en' ? 'en' : defaultLang;
        out.push({
          id: `custom_${lang}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          lang,
          track: obj.track || defaultTrack,
          source: 'Imported',
          kind: obj.kind || 'word',
          headword: String(obj.headword),
          ipa: obj.ipa ? String(obj.ipa) : undefined,
          stress: obj.stress ? String(obj.stress) : undefined,
          connectedSpeech: obj.connectedSpeech ? String(obj.connectedSpeech) : undefined,
          meaningJa: String(obj.meaningJa || ''),
          nuanceEn: obj.nuanceEn ? String(obj.nuanceEn) : undefined,
          collocations: Array.isArray(obj.collocations) ? obj.collocations : [],
          paraphrase: Array.isArray(obj.paraphrase) ? obj.paraphrase : [],
          contrast: Array.isArray(obj.contrast) ? obj.contrast : [],
          example: obj.example ? String(obj.example) : undefined,
          cloze: obj.cloze ? String(obj.cloze) : undefined,
          clozeAnswer: obj.clozeAnswer ? String(obj.clozeAnswer) : undefined,
          clozeNote: obj.clozeNote ? String(obj.clozeNote) : undefined,
          register: obj.register || 'business',
          difficulty: obj.difficulty || 4,
          tags: Array.isArray(obj.tags) ? obj.tags : ['imported', lang],
        });
      } catch {
        // skip malformed JSONL line
      }
    } else if (line.includes('\t')) {
      const [headword, meaningJa = '', example = '', ipa = '', stress = ''] = line.split('\t');
      if (!headword.trim()) continue;
      out.push({
        id: `custom_${defaultLang}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        lang: defaultLang,
        track: defaultTrack,
        source: 'Imported',
        kind: 'word',
        headword: headword.trim(),
        ipa: ipa.trim() || undefined,
        stress: stress.trim() || undefined,
        meaningJa: meaningJa.trim(),
        example: example.trim() || undefined,
        register: 'business',
        difficulty: 4,
        tags: ['imported', defaultLang],
      });
    }
  }
  return out;
}
