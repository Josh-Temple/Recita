import type { LanguageId } from './types';

const BCP47_MAP: Record<LanguageId, string> = {
  en: 'en-US',
  zh: 'zh-CN',
};

let cachedVoices: SpeechSynthesisVoice[] = [];
let voicesBound = false;

function refreshVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const next = window.speechSynthesis.getVoices();
  if (next.length) cachedVoices = next;
  return cachedVoices;
}

function ensureVoicesListener() {
  if (voicesBound || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  voicesBound = true;
  refreshVoices();
  window.speechSynthesis.addEventListener?.('voiceschanged', refreshVoices);
}

export function stopSpeech(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}

function pickVoice(lang: LanguageId): SpeechSynthesisVoice | null {
  ensureVoicesListener();
  const voices = cachedVoices.length ? cachedVoices : refreshVoices();
  if (!voices.length) return null;

  const target = BCP47_MAP[lang].toLowerCase();
  const prefix = lang.toLowerCase();

  return (
    voices.find((v) => v.lang.toLowerCase().replace('_', '-') === target) ||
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
    const synth = window.speechSynthesis;
    synth.cancel();
    if (synth.paused) synth.resume();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = BCP47_MAP[lang];
    const voice = pickVoice(lang);
    if (voice) u.voice = voice;
    u.rate = rate;
    synth.speak(u);
    return true;
  } catch {
    return false;
  }
}
