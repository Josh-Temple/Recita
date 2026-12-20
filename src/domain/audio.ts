import type { LanguageId } from './types';

const BCP47_MAP: Record<LanguageId, string> = {
  en: 'en-US',
  zh: 'zh-CN',
};

export interface VoiceOption {
  name: string;
  lang: string;
  localService: boolean;
}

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

export function listVoicesForLang(lang: LanguageId): VoiceOption[] {
  ensureVoicesListener();
  const voices = cachedVoices.length ? cachedVoices : refreshVoices();
  const prefix = lang.toLowerCase();
  const seen = new Set<string>();
  const out: VoiceOption[] = [];
  for (const v of voices) {
    if (!v.lang.toLowerCase().startsWith(prefix)) continue;
    if (seen.has(v.name)) continue;
    seen.add(v.name);
    out.push({ name: v.name, lang: v.lang, localService: Boolean(v.localService) });
  }
  return out;
}

export function stopSpeech(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    if (synth.speaking || synth.pending) {
      synth.cancel();
    }
  } catch {
    // ignore
  }
}

function pickVoice(lang: LanguageId, preferredVoiceName?: string): SpeechSynthesisVoice | null {
  ensureVoicesListener();
  const voices = cachedVoices.length ? cachedVoices : refreshVoices();
  if (!voices.length) return null;

  if (preferredVoiceName) {
    const exact = voices.find((v) => v.name === preferredVoiceName);
    if (exact) return exact;
  }

  const target = BCP47_MAP[lang].toLowerCase();
  const prefix = lang.toLowerCase();

  return (
    voices.find((v) => v.lang.toLowerCase().replace('_', '-') === target) ||
    voices.find((v) => v.lang.toLowerCase().replace('_', '-').startsWith(target)) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ||
    null
  );
}

export function speakText(
  text: string,
  rate = 1.0,
  lang: LanguageId = 'en',
  preferredVoiceName?: string
): boolean {
  if (!text || typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return false;
  }
  try {
    const synth = window.speechSynthesis;
    if (synth.speaking || synth.pending) synth.cancel();
    if (synth.paused) synth.resume();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = BCP47_MAP[lang];
    const voice = pickVoice(lang, preferredVoiceName);
    if (voice) u.voice = voice;
    u.rate = rate;
    u.onerror = () => {
      // swallow synthesis cancel/interruption errors cleanly
    };
    synth.speak(u);
    return true;
  } catch {
    return false;
  }
}

/**
 * Queues 0.8x slow model followed immediately by 1.0x natural speed within the same
 * user-gesture tick so iOS Safari does not block the second utterance.
 */
export function speakStepUp(
  text: string,
  lang: LanguageId = 'en',
  preferredVoiceName?: string
): boolean {
  if (!text || typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return false;
  }
  try {
    const synth = window.speechSynthesis;
    if (synth.speaking || synth.pending) synth.cancel();
    if (synth.paused) synth.resume();
    const voice = pickVoice(lang, preferredVoiceName);

    const slow = new SpeechSynthesisUtterance(text);
    slow.lang = BCP47_MAP[lang];
    if (voice) slow.voice = voice;
    slow.rate = 0.8;
    slow.onerror = (ev) => {
      if (ev.error === 'canceled' || ev.error === 'interrupted') return;
      stopSpeech();
    };

    const normal = new SpeechSynthesisUtterance(text);
    normal.lang = BCP47_MAP[lang];
    if (voice) normal.voice = voice;
    normal.rate = 1.0;
    normal.onerror = () => {
      // ignore
    };

    synth.speak(slow);
    synth.speak(normal);
    return true;
  } catch {
    return false;
  }
}
