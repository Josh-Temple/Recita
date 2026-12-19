import type { LanguageId } from './types';

const BCP47_MAP: Record<LanguageId, string> = {
  en: 'en-US',
  zh: 'zh-CN',
};

function pickVoice(lang: LanguageId): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;

  const target = BCP47_MAP[lang].toLowerCase();
  const prefix = lang.toLowerCase();

  return (
    voices.find((v) => v.lang.toLowerCase() === target) ||
    voices.find((v) => v.lang.toLowerCase().replace('_', '-').startsWith(target)) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ||
    null
  );
}

export function speakText(text: string, rate = 1.0, lang: LanguageId = 'en'): boolean {
  if (!text || typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = BCP47_MAP[lang];
    const voice = pickVoice(lang);
    if (voice) u.voice = voice;
    u.rate = rate;
    window.speechSynthesis.speak(u);
    return true;
  } catch {
    return false;
  }
}
