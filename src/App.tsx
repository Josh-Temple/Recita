import React, { useEffect, useMemo, useRef, useState } from 'react';
import { computeLanguageAnalytics, FAST_RESPONSE_THRESHOLD_MS } from './domain/analytics';
import { listVoicesForLang, speakStepUp, speakText, stopSpeech, type VoiceOption } from './domain/audio';
import { buildBackupJson, parseBackupJson, type LexisBackup } from './domain/backup';
import {
  analyzeImmersionText,
  buildImmersionCard,
  buildImmersionDeckFromSentences,
  getComprehensibilityBand,
  type ImmersionStats,
  type ImmersionToken,
} from './domain/immersion';
import { parseImportText } from './domain/importer';
import {
  getProgressForItem,
  LANGUAGE_PACKS,
  loadLanguageItems,
  makeProgressKey,
  normalizeDirection,
  SUPPORTED_LANGUAGES,
} from './domain/language';
import { buildPatternPuzzle, isPatternExactMatch, type PatternTile } from './domain/pattern';
import { applyStudyPreset, detectActivePreset, STUDY_PRESETS } from './domain/presets';
import { chunkSentence } from './domain/rsvp';
import {
  buildSessionQueue,
  computeNextProgress,
  countNewIntroducedToday,
  getLatencyBand,
  getWeakReason,
  isDue,
  reinsertCard,
} from './domain/scheduler';
import {
  loadBootSettingsSync,
  loadPersistedState,
  savePersistedState,
} from './domain/storage';
import type {
  AppSettings,
  LanguageId,
  LearningMode,
  LexisItem,
  ProgressRecord,
  Rating,
  SavedImmersionDoc,
  SessionCard,
  StudyPresetId,
  TrackId,
} from './domain/types';

type AppView = 'drill' | 'immerse' | 'stats' | 'library' | 'import' | 'settings';

const SAMPLE_IMMERSION: Record<LanguageId, string> = {
  en: `1
00:00:01,000 --> 00:00:04,500
The committee decided to <i>expedite</i> the rollout after preliminary results proved resilient.

2
00:00:04,800 --> 00:00:08,900
Although the forecast looked volatile, senior analysts remained pragmatic and scrutinized every assumption.`,
  zh: `1
00:00:01,000 --> 00:00:04,500
虽然市场波动很大，但是团队依然冷静地推进了这个核心项目。

2
00:00:04,800 --> 00:00:09,000
从长远来看，只有不断优化用户体验，才能在激烈的竞争中脱颖而出。`,
};

const MODE_LABELS: [LearningMode, string][] = [
  ['vocab', 'Vocab 単語'],
  ['cloze', 'Cloze 穴埋め'],
  ['pattern', 'Pattern 語順'],
  ['echo', 'Echo 聴解'],
  ['shadow', 'Shadow 発話'],
  ['rsvp', 'RSVP 速読'],
];

const NAV_TABS: [AppView, string][] = [
  ['drill', 'Drill'],
  ['immerse', 'Immerse'],
  ['stats', 'Stats'],
  ['library', 'Library'],
  ['import', 'Import'],
  ['settings', 'Settings'],
];

function renderEnglishStress(stress: string) {
  return stress.split(/(\b[A-Z]{2,}\b)/g).map((part, idx) =>
    /^[A-Z]{2,}$/.test(part) ? (
      <span key={idx} className="stress-syl">
        {part}
      </span>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

function renderChineseTones(tonePattern: string) {
  const tones = tonePattern.split('-').filter(Boolean);
  return (
    <span className="tone-strip mono" title="1声:青 / 2声:緑 / 3声:紫 / 4声:赤 / 軽声:灰">
      {tones.map((t, idx) => (
        <span key={idx} className={`tone-pill tone-${/^[1-5]$/.test(t) ? t : '5'}`}>
          {t === '5' ? '·' : t}
        </span>
      ))}
    </span>
  );
}

function pickSupportedRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/mp4',
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // ignore unsupported query
    }
  }
  return '';
}

function pctWidth(count: number, total: number): string {
  if (!total || count <= 0) return '0%';
  return `${Math.max(2, Math.round((count / total) * 100))}%`;
}

function shouldMeasureLatency(mode: LearningMode): boolean {
  return mode === 'vocab' || mode === 'cloze' || mode === 'pattern';
}

export default function App() {
  const bootSettings = useMemo(loadBootSettingsSync, []);
  const [hydrated, setHydrated] = useState(false);
  const [packLoading, setPackLoading] = useState(true);
  const [builtinItems, setBuiltinItems] = useState<LexisItem[]>([]);

  const [view, setView] = useState<AppView>('drill');
  const [progress, setProgress] = useState<Record<string, ProgressRecord>>({});
  const [customItems, setCustomItems] = useState<LexisItem[]>([]);
  const [savedImmersion, setSavedImmersion] = useState<SavedImmersionDoc[]>([]);
  const [settings, setSettings] = useState<AppSettings>(bootSettings);
  const [track, setTrack] = useState<TrackId>(LANGUAGE_PACKS[bootSettings.language].defaultTrack);
  const [controlsOpen, setControlsOpen] = useState(false);

  const [queue, setQueue] = useState<SessionCard[]>([]);
  const [qIndex, setQIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [revealElapsedMs, setRevealElapsedMs] = useState<number | null>(null);
  const [hintLevel, setHintLevel] = useState(0);
  const [typed, setTyped] = useState('');
  const [typeMatch, setTypeMatch] = useState('');
  const [sessionTimes, setSessionTimes] = useState<number[]>([]);
  const [sessionWeak, setSessionWeak] = useState<string[]>([]);
  const [toast, setToast] = useState('');

  // Two-tap destructive safeguard + backup restore preview confirmation
  const [armedKey, setArmedKey] = useState<string | null>(null);
  const armedTimerRef = useRef<number | null>(null);
  const [pendingRestore, setPendingRestore] = useState<LexisBackup | null>(null);

  // RSVP state
  const [rsvpIdx, setRsvpIdx] = useState(0);
  const [rsvpPlaying, setRsvpPlaying] = useState(false);

  // Pattern state
  const [patternSelected, setPatternSelected] = useState<PatternTile[]>([]);

  // Shadow state (iOS Safari safeguards + rep counter)
  const [isRecording, setIsRecording] = useState(false);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [micNote, setMicNote] = useState('');
  const [shadowReps, setShadowReps] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recGenRef = useRef(0);
  const playbackRef = useRef<HTMLAudioElement | null>(null);

  // Voices list for Settings
  const [voicesEn, setVoicesEn] = useState<VoiceOption[]>([]);
  const [voicesZh, setVoicesZh] = useState<VoiceOption[]>([]);

  // Immersion Reader (Phase 4 + v6.1 Saved Library with activeDocId)
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [immTitle, setImmTitle] = useState('');
  const [immRawText, setImmRawText] = useState('');
  const [immSubmitted, setImmSubmitted] = useState('');
  const [selectedImm, setSelectedImm] = useState<{
    sentenceIndex: number;
    tokenIndex: number;
    token: ImmersionToken;
    sentenceText: string;
  } | null>(null);
  const [immMeaningInput, setImmMeaningInput] = useState('');

  // Library / Custom Card Editor / Import state
  const [search, setSearch] = useState('');
  const [libFilter, setLibFilter] = useState<'all' | 'due' | 'weak' | 'slow' | 'unseen' | 'custom'>('all');
  const [libLimit, setLibLimit] = useState(120);
  const [editingItem, setEditingItem] = useState<(LexisItem & { _origHeadword?: string }) | null>(null);
  const [importText, setImportText] = useState('');
  const [importTrack, setImportTrack] = useState<string>(LANGUAGE_PACKS[bootSettings.language].defaultTrack);
  const [importMsg, setImportMsg] = useState('');

  // Visibility-aware recall timer (pauses on tab switch / phone lock)
  const visibleSinceRef = useRef<number | null>(Date.now());
  const elapsedAccumRef = useRef<number>(0);

  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const lang: LanguageId = settings.language;
  const packMeta = LANGUAGE_PACKS[lang];
  const normalizedDirection = normalizeDirection(settings.direction);
  const activeVoice = lang === 'zh' ? settings.voiceNameZh : settings.voiceNameEn;
  const activePreset = useMemo(() => detectActivePreset(settings), [settings]);

  function resetCardTimer() {
    elapsedAccumRef.current = 0;
    visibleSinceRef.current = typeof document !== 'undefined' && document.hidden ? null : Date.now();
  }

  function readCardElapsedMs(): number {
    const running = visibleSinceRef.current !== null ? Math.max(0, Date.now() - visibleSinceRef.current) : 0;
    return Math.min(30000, Math.max(200, elapsedAccumRef.current + running));
  }

  // Pause recall timer when tab is hidden / phone locked
  useEffect(() => {
    function onVis() {
      if (document.hidden) {
        if (visibleSinceRef.current !== null) {
          elapsedAccumRef.current += Math.max(0, Date.now() - visibleSinceRef.current);
          visibleSinceRef.current = null;
        }
      } else if (visibleSinceRef.current === null) {
        visibleSinceRef.current = Date.now();
      }
    }
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  function armOrRun(key: string, action: () => void) {
    if (armedKey === key) {
      if (armedTimerRef.current !== null) {
        window.clearTimeout(armedTimerRef.current);
        armedTimerRef.current = null;
      }
      setArmedKey(null);
      action();
      return;
    }
    setArmedKey(key);
    if (armedTimerRef.current !== null) window.clearTimeout(armedTimerRef.current);
    armedTimerRef.current = window.setTimeout(() => {
      setArmedKey(null);
      armedTimerRef.current = null;
    }, 4000);
  }

  function refreshVoiceLists() {
    setVoicesEn(listVoicesForLang('en'));
    setVoicesZh(listVoicesForLang('zh'));
  }

  useEffect(() => {
    refreshVoiceLists();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const handler = () => refreshVoiceLists();
      window.speechSynthesis.addEventListener?.('voiceschanged', handler);
      return () => window.speechSynthesis.removeEventListener?.('voiceschanged', handler);
    }
    return undefined;
  }, []);

  function notify(msg: string) {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast('');
      toastTimerRef.current = null;
    }, 2600);
  }

  function stopPlayback() {
    if (playbackRef.current) {
      try {
        playbackRef.current.pause();
        playbackRef.current.currentTime = 0;
      } catch {
        // ignore
      }
      playbackRef.current = null;
    }
  }

  function cleanupRecording() {
    recGenRef.current += 1;
    stopPlayback();
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    setIsRecording(false);
    setRecordedUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setMicNote('');
  }

  useEffect(() => {
    return () => {
      cleanupRecording();
      stopSpeech();
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (armedTimerRef.current !== null) window.clearTimeout(armedTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Hydrate from IndexedDB
  useEffect(() => {
    let active = true;
    loadPersistedState().then(({ state, migratedFromV3 }) => {
      if (!active) return;
      setProgress(state.progress);
      setCustomItems(state.customItems);
      setSavedImmersion(state.savedImmersion || []);
      setSettings(state.settings);
      const nextPack = LANGUAGE_PACKS[state.settings.language];
      setTrack(nextPack.defaultTrack);
      setImportTrack(nextPack.defaultTrack);
      setHydrated(true);
      if (migratedFromV3) {
        notify('v3学習データをIndexedDBへ自動移行しました');
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Dynamically load active language pack
  useEffect(() => {
    let active = true;
    setPackLoading(true);
    loadLanguageItems(lang).then((items) => {
      if (!active) return;
      setBuiltinItems(items);
      setPackLoading(false);
    });
    return () => {
      active = false;
    };
  }, [lang]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', settings.dark);
  }, [settings.dark]);

  useEffect(() => {
    if (!hydrated) return;
    void savePersistedState(progress, customItems, settings, savedImmersion);
  }, [hydrated, progress, customItems, settings, savedImmersion]);

  useEffect(() => {
    if (view !== 'drill') {
      stopSpeech();
      cleanupRecording();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const langCustomItems = useMemo(
    () => customItems.filter((i) => (i.lang || 'en') === lang),
    [customItems, lang]
  );
  const customIdSet = useMemo(() => new Set(langCustomItems.map((i) => i.id)), [langCustomItems]);
  const allItems = useMemo(() => [...builtinItems, ...langCustomItems], [builtinItems, langCustomItems]);
  const itemMap = useMemo(() => new Map(allItems.map((i) => [i.id, i])), [allItems]);
  const existingHeadwordSet = useMemo(
    () => new Set(allItems.map((i) => i.headword.trim().toLowerCase())),
    [allItems]
  );
  const customHeadwordSet = useMemo(
    () => new Set(langCustomItems.map((i) => i.headword.trim().toLowerCase())),
    [langCustomItems]
  );

  const introducedToday = useMemo(() => countNewIntroducedToday(progress, lang), [progress, lang]);

  function getRec(itemId: string): ProgressRecord | undefined {
    return getProgressForItem(progress, lang, itemId);
  }

  function hasSentence(i: LexisItem): boolean {
    if (!i.example) return false;
    return lang === 'zh' ? i.example.length >= 8 : i.example.split(/\s+/).length >= 5;
  }

  function filterItemsForMode(items: LexisItem[], mode: LearningMode): LexisItem[] {
    if (mode === 'cloze') return items.filter((i) => Boolean(i.cloze));
    if (mode === 'echo' || mode === 'shadow') return items.filter((i) => Boolean(i.example || i.headword));
    if (mode === 'rsvp' || mode === 'pattern') return items.filter(hasSentence);
    return items.filter((i) => i.track !== 'echoir' && i.track !== 'zh_echo');
  }

  function getTrackItems(t: TrackId): LexisItem[] {
    if (t === 'weak') {
      return allItems.filter((i) => getWeakReason(getRec(i.id), settings.slowThresholdMs) !== null);
    }
    return allItems.filter((i) => i.track === t);
  }

  function startSession(
    targetTrack = track,
    mode = settings.learningMode,
    forcedIds?: string[],
    allowAhead = false
  ) {
    cleanupRecording();
    stopSpeech();
    if (!allItems.length) {
      setQueue([]);
      return;
    }
    let pool: LexisItem[];
    if (forcedIds && forcedIds.length) {
      const set = new Set(forcedIds);
      const matched = allItems.filter((i) => set.has(i.id));
      const modeFiltered = filterItemsForMode(matched, mode);
      pool = modeFiltered.length ? modeFiltered : matched;
    } else {
      const base = getTrackItems(targetTrack);
      pool = filterItemsForMode(base, mode);
    }
    const remainingNewToday =
      settings.dailyNewLimit >= 999
        ? undefined
        : Math.max(0, settings.dailyNewLimit - countNewIntroducedToday(progress, lang));
    const nextQueue = buildSessionQueue(
      pool,
      progress,
      settings.sessionSize,
      Date.now(),
      lang,
      allowAhead ? undefined : remainingNewToday,
      allowAhead
    );
    setQueue(nextQueue);
    setQIndex(0);
    setRevealed(false);
    setRevealElapsedMs(null);
    setHintLevel(0);
    setTyped('');
    setTypeMatch('');
    setPatternSelected([]);
    setShadowReps(0);
    setSessionTimes([]);
    setSessionWeak([]);
    setRsvpIdx(0);
    setRsvpPlaying(mode === 'rsvp');
    resetCardTimer();
  }

  useEffect(() => {
    if (packLoading || !hydrated) return;
    startSession(track, settings.learningMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packLoading, hydrated, lang, track, settings.learningMode, settings.sessionSize, settings.dailyNewLimit]);

  function handleSwitchLanguage(nextLang: LanguageId) {
    if (nextLang === lang) return;
    cleanupRecording();
    stopSpeech();
    const nextPack = LANGUAGE_PACKS[nextLang];
    setSettings((s) => ({ ...s, language: nextLang }));
    setTrack(nextPack.defaultTrack);
    setImportTrack(nextPack.defaultTrack);
    setSearch('');
    setLibLimit(120);
    setSelectedImm(null);
    setImmSubmitted('');
    setImmTitle('');
    setActiveDocId(null);
    setEditingItem(null);
    notify(`${nextPack.label} に切り替えました`);
  }

  const currentEntry = queue[qIndex];
  const currentItem = currentEntry ? itemMap.get(currentEntry.itemId) : undefined;
  const rsvpChunks = useMemo(
    () => (currentItem ? chunkSentence(currentItem.example || currentItem.headword, lang) : []),
    [currentItem?.id, lang]
  );
  const patternPuzzle = useMemo(
    () =>
      currentItem && settings.learningMode === 'pattern'
        ? buildPatternPuzzle(currentItem.example || currentItem.headword, lang, `${currentItem.id}_${qIndex}`)
        : null,
    [currentItem?.id, settings.learningMode, lang, qIndex]
  );

  // Per-mode prompt auto-play
  useEffect(() => {
    if (view !== 'drill' || !currentItem || revealed) return;
    const shouldSpeak = Boolean(settings.autoSpeakModes?.[settings.learningMode]);
    if (!shouldSpeak) return;
    const text =
      settings.learningMode === 'echo' ||
      settings.learningMode === 'shadow' ||
      settings.learningMode === 'rsvp' ||
      settings.learningMode === 'pattern'
        ? currentItem.example || currentItem.headword
        : currentItem.headword;
    speakText(text, settings.speechRate, lang, activeVoice);
  }, [qIndex, view, settings.autoSpeakModes, settings.learningMode, currentItem?.id, revealed, settings.speechRate, lang, activeVoice]);

  // RSVP chunk playback timer
  useEffect(() => {
    if (view !== 'drill' || settings.learningMode !== 'rsvp' || !rsvpPlaying || revealed || !rsvpChunks.length) {
      return;
    }
    const chunk = rsvpChunks[rsvpIdx] || '';
    const units =
      lang === 'zh'
        ? Math.max(1, chunk.replace(/[，。、；：！？\s]/g, '').length / 2)
        : Math.max(1, chunk.split(/\s+/).length);
    const delayMs = Math.max(180, Math.round((60000 / settings.rsvpWpm) * units));
    const timer = window.setTimeout(() => {
      if (rsvpIdx + 1 < rsvpChunks.length) {
        setRsvpIdx((i) => i + 1);
      } else {
        setRsvpPlaying(false);
      }
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [view, settings.learningMode, rsvpPlaying, revealed, rsvpIdx, rsvpChunks, settings.rsvpWpm, lang]);

  async function toggleShadowRecord() {
    if (isRecording && recorderRef.current) {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
      setIsRecording(false);
      return;
    }
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setMicNote('このブラウザは録音非対応です（口頭シャドーイングでそのまま自己判定できます）');
      return;
    }
    try {
      stopSpeech();
      stopPlayback();
      const gen = ++recGenRef.current;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (recGenRef.current !== gen) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const mimeType = pickSupportedRecorderMime();
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recChunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) recChunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (recGenRef.current !== gen) return;
        const type = rec.mimeType || mimeType || 'audio/mp4';
        const blob = new Blob(recChunksRef.current, { type });
        if (blob.size === 0) return;
        const url = URL.createObjectURL(blob);
        setRecordedUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
      };
      recorderRef.current = rec;
      rec.start();
      setIsRecording(true);
      setShadowReps((r) => r + 1);
      setMicNote('');
    } catch {
      setMicNote('マイク権限がないため、口頭シャドーイングで自己判定してください');
    }
  }

  function playRecordedAudio() {
    if (!recordedUrl) return;
    stopSpeech();
    stopPlayback();
    const audio = new Audio(recordedUrl);
    playbackRef.current = audio;
    audio.onended = () => {
      if (playbackRef.current === audio) playbackRef.current = null;
    };
    void audio.play().catch(() => {
      setMicNote('録音再生に失敗しました（端末の消音設定をご確認ください）');
    });
  }

  function handleReveal() {
    if (revealed || !currentItem) return;
    if (isRecording && recorderRef.current) {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
      setIsRecording(false);
    }
    const elapsed = readCardElapsedMs();
    setRevealElapsedMs(elapsed);
    setRevealed(true);
    setRsvpPlaying(false);
    if (settings.autoSpeakOnReveal && settings.learningMode !== 'echo' && settings.learningMode !== 'shadow') {
      speakText(currentItem.headword, settings.speechRate, lang, activeVoice);
    }
    if (settings.judgeMode === 'type' && typed.trim()) {
      const target =
        settings.learningMode === 'cloze'
          ? currentItem.clozeAnswer || currentItem.headword
          : normalizedDirection === 'ja-target'
          ? currentItem.headword
          : currentItem.meaningJa;
      const norm = (s: string) => s.trim().toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '');
      const nt = norm(target);
      const ny = norm(typed);
      const ok = Boolean(ny) && (nt.includes(ny) || ny === nt);
      setTypeMatch(ok ? 'OK — 自己判定へ進んでください' : '差分あり — 解答と見比べて判定してください');
    }
  }

  function handleRate(rating: Rating) {
    if (!currentItem) return;
    cleanupRecording();
    stopSpeech();
    const measureLat = shouldMeasureLatency(settings.learningMode);
    const elapsed = revealElapsedMs !== null ? revealElapsedMs : readCardElapsedMs();
    if (measureLat) {
      setSessionTimes((prev) => [...prev, elapsed]);
    }

    const key = makeProgressKey(lang, currentItem.id);
    const { record, reinsertOffset } = computeNextProgress(
      getRec(currentItem.id),
      rating,
      elapsed,
      settings.slowThresholdMs,
      Date.now(),
      measureLat
    );
    setProgress((prev) => ({ ...prev, [key]: record }));

    if (rating === 'again' || rating === 'hard' || (measureLat && elapsed >= settings.slowThresholdMs)) {
      setSessionWeak((prev) => (prev.includes(currentItem.id) ? prev : [...prev, currentItem.id]));
    }
    if (reinsertOffset !== null) {
      setQueue((prev) => reinsertCard(prev, qIndex, currentItem.id, reinsertOffset));
    }

    setQIndex((prev) => prev + 1);
    setRevealed(false);
    setRevealElapsedMs(null);
    setHintLevel(0);
    setTyped('');
    setTypeMatch('');
    setPatternSelected([]);
    setShadowReps(0);
    setRsvpIdx(0);
    setRsvpPlaying(settings.learningMode === 'rsvp');
    resetCardTimer();
  }

  // Touch swipe handlers (ignoring interactive controls)
  function onTouchStart(e: React.TouchEvent) {
    if (!settings.swipeEnabled || !revealed) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, select, a, label')) return;
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  }

  function onTouchEnd(e: React.TouchEvent) {
    if (!settings.swipeEnabled || !revealed || !touchStartRef.current) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = t.clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (Math.abs(dx) >= 65 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0) handleRate('again');
      else handleRate('good');
    }
  }

  function onTouchCancel() {
    touchStartRef.current = null;
  }

  // Ref-backed single keyboard listener (handles Escape drawer close + focus guards)
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (selectedImm) setSelectedImm(null);
      else if (editingItem) setEditingItem(null);
      else if (controlsOpen) setControlsOpen(false);
      else if (pendingRestore) setPendingRestore(null);
      return;
    }
    if (view !== 'drill' || selectedImm || editingItem) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const active = document.activeElement as HTMLElement | null;
    const tag = (active?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active?.isContentEditable) {
      if (e.key === 'Enter' && tag === 'INPUT' && !revealed) {
        e.preventDefault();
        handleReveal();
      }
      return;
    }
    if ((e.key === ' ' || e.key === 'Enter') && (tag === 'BUTTON' || tag === 'A')) {
      return;
    }
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (!revealed) handleReveal();
    } else if (e.key.toLowerCase() === 'h' && !revealed) {
      setHintLevel((h) => Math.min(2, h + 1));
    } else if (e.key.toLowerCase() === 'r' && settings.learningMode === 'shadow') {
      e.preventDefault();
      void toggleShadowRecord();
    } else if (e.key.toLowerCase() === 'a' && currentItem) {
      const text =
        settings.learningMode === 'echo' ||
        settings.learningMode === 'rsvp' ||
        settings.learningMode === 'pattern' ||
        settings.learningMode === 'shadow'
          ? currentItem.example || currentItem.headword
          : revealed && currentItem.example
          ? `${currentItem.headword}${lang === 'zh' ? '。' : '. '}${currentItem.example}`
          : currentItem.headword;
      speakText(text, settings.speechRate, lang, activeVoice);
    } else if (revealed) {
      if (e.key === '1') handleRate('again');
      else if (e.key === '2') handleRate(settings.scale === '2' ? 'again' : 'hard');
      else if (e.key === '3') handleRate('good');
      else if (e.key === '4') handleRate(settings.scale === '2' ? 'good' : 'easy');
    }
  };

  useEffect(() => {
    const listener = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  // Immersion analysis & SLA strict 95-98% comprehensibility band
  const immersionAnalysis = useMemo(() => {
    if (!immSubmitted.trim()) return null;
    return analyzeImmersionText(immSubmitted, lang, allItems, progress, settings.slowThresholdMs);
  }, [immSubmitted, lang, allItems, progress, settings.slowThresholdMs]);

  const immersionBand = useMemo(
    () => (immersionAnalysis ? getComprehensibilityBand(immersionAnalysis.stats.strictCoveragePct) : null),
    [immersionAnalysis]
  );

  const topUnseenTokens = useMemo(() => {
    if (!immersionAnalysis) return [];
    const seen = new Set<string>();
    const out: { text: string; sentenceText: string }[] = [];
    for (const s of immersionAnalysis.sentences) {
      for (const t of s.tokens) {
        if (!t.isWord || t.status !== 'unseen') continue;
        const key = t.normalized || t.text.toLowerCase();
        if (seen.has(key) || (lang === 'en' && key.length < 4)) continue;
        seen.add(key);
        out.push({ text: t.text, sentenceText: s.text });
        if (out.length >= 10) return out;
      }
    }
    return out;
  }, [immersionAnalysis, lang]);

  const langSavedDocs = useMemo(
    () => savedImmersion.filter((d) => d.lang === lang),
    [savedImmersion, lang]
  );

  // Memoized saved-doc live coverage map (only computed on immerse view)
  const savedDocStatsMap = useMemo(() => {
    const map = new Map<string, ImmersionStats>();
    if (view !== 'immerse') return map;
    for (const doc of langSavedDocs) {
      map.set(
        doc.id,
        analyzeImmersionText(doc.rawText, lang, allItems, progress, settings.slowThresholdMs).stats
      );
    }
    return map;
  }, [view, langSavedDocs, lang, allItems, progress, settings.slowThresholdMs]);

  // Mastery Analytics
  const analytics = useMemo(
    () => computeLanguageAnalytics(lang, allItems, progress, settings.slowThresholdMs),
    [lang, allItems, progress, settings.slowThresholdMs]
  );

  const dueCount = analytics.dueCount;
  const weakCount = analytics.weakBreakdown.total;
  const avgSec = sessionTimes.length
    ? (sessionTimes.reduce((a, b) => a + b, 0) / sessionTimes.length / 1000).toFixed(1)
    : '--';

  const trackButtons = useMemo(
    () =>
      packMeta.tracks.map((t) => ({
        id: t.id,
        label:
          t.id === 'weak'
            ? `${t.label} (${weakCount})`
            : `${t.label} (${allItems.filter((i) => i.track === t.id).length})`,
      })),
    [packMeta, allItems, weakCount]
  );

  const libraryItems = useMemo(() => {
    let items = libFilter === 'custom' ? langCustomItems : getTrackItems(track);
    if (libFilter === 'due') items = items.filter((i) => isDue(getProgressForItem(progress, lang, i.id)));
    if (libFilter === 'weak')
      items = items.filter(
        (i) => getWeakReason(getProgressForItem(progress, lang, i.id), settings.slowThresholdMs) !== null
      );
    if (libFilter === 'slow')
      items = items.filter(
        (i) => (getProgressForItem(progress, lang, i.id)?.avgResponseMs || 0) >= settings.slowThresholdMs
      );
    if (libFilter === 'unseen') items = items.filter((i) => !getProgressForItem(progress, lang, i.id));
    const q = search.trim().toLowerCase();
    if (q) {
      items = items.filter((i) =>
        [i.headword, i.ipa || '', i.meaningJa, i.nuanceEn || '', ...(i.paraphrase || []), ...(i.tags || [])]
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track, libFilter, search, progress, allItems, langCustomItems, settings.slowThresholdMs, lang]);

  function handleExportBackup() {
    const json = buildBackupJson(progress, customItems, settings, savedImmersion);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lexis-v6-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify('JSONバックアップを保存しました');
  }

  function handleRestoreFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseBackupJson(String(reader.result || ''));
      if (!parsed) {
        notify('バックアップJSONの読み込みに失敗しました');
        return;
      }
      setPendingRestore(parsed);
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function applyPendingRestore() {
    if (!pendingRestore) return;
    setProgress(pendingRestore.progress);
    setCustomItems(pendingRestore.customItems);
    if (pendingRestore.savedImmersion) setSavedImmersion(pendingRestore.savedImmersion);
    if (pendingRestore.settings) {
      const restoredLang: LanguageId =
        pendingRestore.settings.language === 'zh' || pendingRestore.settings.language === 'en'
          ? pendingRestore.settings.language
          : settings.language;
      setSettings((prev) => ({
        ...prev,
        ...pendingRestore.settings,
        autoSpeakModes: { ...prev.autoSpeakModes, ...(pendingRestore.settings?.autoSpeakModes || {}) },
        language: restoredLang,
        direction: normalizeDirection(pendingRestore.settings?.direction ?? prev.direction),
      }));
      const nextPack = LANGUAGE_PACKS[restoredLang];
      setTrack(nextPack.defaultTrack);
      setImportTrack(nextPack.defaultTrack);
    }
    notify(
      `復元完了（進捗 ${Object.keys(pendingRestore.progress).length} / カード ${pendingRestore.customItems.length} / 記事 ${pendingRestore.savedImmersion?.length || 0}）`
    );
    setPendingRestore(null);
  }

  function handleImport() {
    const added = parseImportText(importText, importTrack, lang);
    if (!added.length) {
      setImportMsg('取り込める行がありませんでした（JSONL または TSV を確認してください）');
      return;
    }
    setCustomItems((prev) => [...prev, ...added]);
    setImportText('');
    setImportMsg(`${packMeta.label} に ${added.length}件を追加しました`);
    setTrack(importTrack);
    notify(`${added.length}件を追加`);
  }

  function handleSaveImmersionDoc(forceNew = false) {
    if (!immSubmitted.trim() || !immersionAnalysis) return;
    const now = new Date().toISOString();
    const autoTitle =
      immTitle.trim() ||
      (immersionAnalysis.sentences[0]?.text || immSubmitted.trim()).slice(0, 32) + '…';

    if (!forceNew && activeDocId && savedImmersion.some((d) => d.id === activeDocId)) {
      setSavedImmersion((prev) =>
        prev.map((d) =>
          d.id === activeDocId ? { ...d, title: autoTitle, rawText: immSubmitted, updatedAt: now } : d
        )
      );
      notify(`「${autoTitle}」を上書き更新しました`);
      return;
    }

    const doc: SavedImmersionDoc = {
      id: `doc_${lang}_${Date.now()}`,
      lang,
      title: autoTitle,
      rawText: immSubmitted,
      createdAt: now,
      updatedAt: now,
      initialCoveragePct: immersionAnalysis.stats.strictCoveragePct,
    };
    setSavedImmersion((prev) => [doc, ...prev]);
    setActiveDocId(doc.id);
    notify(`「${autoTitle}」を端末ライブラリに保存しました`);
  }

  function addMinedCard(term: string, sentence: string, meaningJa?: string) {
    const norm = term.trim().toLowerCase();
    if (!norm) return;
    if (customHeadwordSet.has(norm)) {
      notify(`「${term}」はすでに自作カードに登録済みです`);
      return;
    }
    const card = buildImmersionCard(term, sentence, lang, packMeta.defaultTrack, meaningJa);
    setCustomItems((prev) => (prev.some((i) => i.id === card.id) ? prev : [...prev, card]));
    notify(`「${card.headword}」を穴埋めSRSカードとして追加しました`);
  }

  function handleAddImmersionWord() {
    if (!selectedImm) return;
    addMinedCard(
      selectedImm.token.text,
      selectedImm.sentenceText,
      immMeaningInput || selectedImm.token.item?.meaningJa || ''
    );
    setImmMeaningInput('');
    setSelectedImm(null);
  }

  function handleAddImmersionDeck(targetMode: LearningMode) {
    if (!immersionAnalysis || !immersionAnalysis.sentences.length) return;
    const targetTrack = lang === 'zh' ? 'zh_news' : 'news';
    const deck = buildImmersionDeckFromSentences(
      immersionAnalysis.sentences.map((s) => s.text),
      lang,
      targetTrack
    );
    if (!deck.length) return;
    setCustomItems((prev) => {
      const existingIds = new Set(prev.map((i) => i.id));
      const fresh = deck.filter((d) => !existingIds.has(d.id));
      return [...prev, ...fresh];
    });
    setTrack(targetTrack);
    setSettings((s) => ({ ...s, learningMode: targetMode }));
    setView('drill');
    notify(`${deck.length}文を ${targetMode.toUpperCase()} 教材へ追加しました`);
  }

  function handleSaveEditedItem() {
    if (!editingItem || !editingItem.headword.trim()) return;
    const cleanHeadword = editingItem.headword.trim();
    const cleanCloze = (editingItem.cloze || '').trim();
    let cleanClozeAnswer = (editingItem.clozeAnswer || '').trim();
    if (!cleanClozeAnswer || cleanClozeAnswer === (editingItem._origHeadword || '').trim()) {
      cleanClozeAnswer = cleanHeadword;
    }
    if (cleanCloze && !/_{3,}/.test(cleanCloze)) {
      notify('注意: 穴埋め文に ____ が含まれていません（そのまま保存しました）');
    } else {
      notify('カスタムカードを更新しました');
    }
    const { _origHeadword: _o, ...rest } = editingItem;
    const cleaned: LexisItem = {
      ...rest,
      headword: cleanHeadword,
      ipa: (editingItem.ipa || '').trim() || undefined,
      stress: (editingItem.stress || '').trim() || undefined,
      meaningJa: editingItem.meaningJa.trim(),
      example: (editingItem.example || '').trim() || undefined,
      cloze: cleanCloze || undefined,
      clozeAnswer: cleanCloze ? cleanClozeAnswer : undefined,
    };
    setCustomItems((prev) => prev.map((it) => (it.id === cleaned.id ? cleaned : it)));
    setEditingItem(null);
  }

  function handleDeleteCustomItem(id: string) {
    setCustomItems((prev) => prev.filter((it) => it.id !== id));
    const pKey = makeProgressKey(lang, id);
    setProgress((prev) => {
      if (!(pKey in prev)) return prev;
      const next = { ...prev };
      delete next[pKey];
      return next;
    });
    if (editingItem?.id === id) setEditingItem(null);
    notify('カスタムカードと関連進捗を削除しました');
  }

  function handleApplyPreset(presetId: StudyPresetId) {
    setSettings((prev) => applyStudyPreset(prev, presetId));
    const meta = STUDY_PRESETS.find((p) => p.id === presetId);
    notify(`プリセット「${meta?.label || presetId}」を適用しました`);
  }

  function switchMode(mode: LearningMode) {
    cleanupRecording();
    stopSpeech();
    setSettings((s) => ({ ...s, learningMode: mode }));
    if (lang === 'en') {
      if ((mode === 'echo' || mode === 'shadow') && track === 'core') setTrack('echoir');
      if (mode === 'cloze' && (track === 'core' || track === 'echoir')) setTrack('toeic990');
      if (mode === 'vocab' && track === 'echoir') setTrack('toeic990');
      if ((mode === 'rsvp' || mode === 'pattern') && track === 'core') setTrack('news');
    } else if (lang === 'zh') {
      if (mode === 'cloze' && track === 'zh_echo') setTrack('hsk56');
      if (mode === 'vocab' && track === 'zh_echo') setTrack('hsk56');
    }
  }

  const currentRec = currentItem ? getRec(currentItem.id) : undefined;
  const currentWeakReason = currentItem ? getWeakReason(currentRec, settings.slowThresholdMs) : null;
  const importableTracks = packMeta.tracks.filter((t) => t.id !== 'weak' && t.id !== 'echoir' && t.id !== 'zh_echo');
  const patternComplete = Boolean(patternPuzzle && patternSelected.length === patternPuzzle.chunks.length);
  const patternExact = Boolean(
    patternPuzzle && patternComplete && isPatternExactMatch(patternSelected, patternPuzzle.chunks)
  );
  const revealLatencyBand =
    revealElapsedMs !== null && shouldMeasureLatency(settings.learningMode)
      ? getLatencyBand(revealElapsedMs, settings.slowThresholdMs)
      : null;

  const controlsSummary = [
    `${settings.scale}択`,
    `${settings.sessionSize}問`,
    settings.autoSpeakModes?.[settings.learningMode] ? '自動音声ON' : '自動音声OFF',
    settings.swipeEnabled ? 'スワイプON' : 'スワイプOFF',
  ].join(' · ');

  const masteryPct = analytics.totalItems
    ? Math.round((analytics.masteryBands.mastered / analytics.totalItems) * 100)
    : 0;
  const velocityTotal =
    analytics.velocity.fastCount + analytics.velocity.mediumCount + analytics.velocity.slowCount;
  const maxDayCount = Math.max(1, ...analytics.recent7Days.map((d) => d.reviewedCount));

  const missingVoiceEn = Boolean(settings.voiceNameEn && !voicesEn.some((v) => v.name === settings.voiceNameEn));
  const missingVoiceZh = Boolean(settings.voiceNameZh && !voicesZh.some((v) => v.name === settings.voiceNameZh));
  const hasDrawerOpen = Boolean(selectedImm || editingItem);

  return (
    <div className={`wrap ${hasDrawerOpen ? 'has-drawer' : ''}`}>
      <input
        ref={restoreInputRef}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        onChange={handleRestoreFile}
      />

      {/* Editorial Header (2px ink rule) */}
      <header className="header">
        <div className="brand">
          <span className="brand-title">LEXIS</span>
          <span className="badge mono header-ver">v6.1</span>
          <div className="lang-switch" role="group" aria-label="Language switcher">
            {SUPPORTED_LANGUAGES.map((l) => (
              <button
                key={l}
                className={`lang-btn ${lang === l ? 'active' : ''}`}
                onClick={() => handleSwitchLanguage(l)}
              >
                {LANGUAGE_PACKS[l].shortLabel}
              </button>
            ))}
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <span className="mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
            Due {dueCount} · Weak {weakCount}
          </span>
          <button
            className="btn"
            style={{ minHeight: 30, padding: '4px 9px' }}
            onClick={() => setSettings((s) => ({ ...s, dark: !s.dark }))}
          >
            {settings.dark ? 'Light' : 'Dark'}
          </button>
        </div>
      </header>

      {/* Editorial Underline Navigation Rail */}
      <nav className="nav-rail" aria-label="Primary views">
        {NAV_TABS.map(([v, label]) => (
          <button
            key={v}
            className={`nav-tab ${view === v ? 'active' : ''}`}
            aria-current={view === v ? 'page' : undefined}
            onClick={() => setView(v)}
          >
            {label}
          </button>
        ))}
      </nav>

      {/* Pending Backup Restore Confirmation Banner */}
      {pendingRestore && (
        <div className="confirm-banner" style={{ marginBottom: 10 }}>
          <div>
            <strong>バックアップ復元を確認</strong>：進捗 {Object.keys(pendingRestore.progress).length}件 / カード{' '}
            {pendingRestore.customItems.length}件 / 保存記事 {pendingRestore.savedImmersion?.length || 0}
            件で現在のデータを上書きします。
          </div>
          <div className="row">
            <button className="btn" onClick={() => setPendingRestore(null)}>
              キャンセル
            </button>
            <button className="btn btn-danger" onClick={applyPendingRestore}>
              上書き復元を実行
            </button>
          </div>
        </div>
      )}

      {packLoading ? (
        <div className="card" style={{ textAlign: 'center', padding: 32, color: 'var(--subtle)' }}>
          {packMeta.label} パックを読み込み中...
        </div>
      ) : (
        <>
          {/* ===================== VIEW 1: DRILL ===================== */}
          {view === 'drill' && (
            <>
              <section className="chip-rail" aria-label="Learning modes">
                {MODE_LABELS.map(([m, label]) => (
                  <button
                    key={m}
                    className={`chip ${settings.learningMode === m ? 'active' : ''}`}
                    onClick={() => switchMode(m)}
                  >
                    {label}
                  </button>
                ))}
              </section>

              <section className="chip-rail" aria-label="Tracks">
                {trackButtons.map((t) => (
                  <button
                    key={t.id}
                    className={`chip ${track === t.id ? 'active' : ''}`}
                    onClick={() => setTrack(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </section>

              {/* Compact Quick Settings Accordion */}
              <button
                type="button"
                className="controls-toggle"
                aria-expanded={controlsOpen}
                onClick={() => setControlsOpen((o) => !o)}
              >
                <span>クイック設定</span>
                <span className="controls-summary">
                  <span>{controlsSummary}</span>
                  <span className="controls-plus" aria-hidden="true">
                    {controlsOpen ? '−' : '+'}
                  </span>
                </span>
              </button>

              {controlsOpen && (
                <div className="controls-panel">
                  <div className="row" style={{ gap: 6 }}>
                    {STUDY_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        className={`chip ${activePreset === p.id ? 'active' : ''}`}
                        onClick={() => handleApplyPreset(p.id)}
                      >
                        {p.label}
                      </button>
                    ))}
                    <button className="btn" onClick={() => setView('settings')}>
                      詳細設定 →
                    </button>
                  </div>
                  <div className="controls-grid">
                    {(settings.learningMode === 'vocab' || settings.learningMode === 'cloze') && (
                      <label className="controls-field">
                        <span>判定方式</span>
                        <select
                          value={settings.judgeMode}
                          onChange={(e) =>
                            setSettings((s) => ({ ...s, judgeMode: e.target.value as 'self' | 'type' }))
                          }
                        >
                          <option value="self">自己判定</option>
                          <option value="type">入力確認</option>
                        </select>
                      </label>
                    )}
                    <label className="controls-field">
                      <span>評価ボタン</span>
                      <select
                        value={settings.scale}
                        onChange={(e) => setSettings((s) => ({ ...s, scale: e.target.value as '2' | '4' }))}
                      >
                        <option value="4">4択</option>
                        <option value="2">2択</option>
                      </select>
                    </label>
                    {settings.learningMode === 'vocab' && (
                      <label className="controls-field">
                        <span>出題方向</span>
                        <select
                          value={normalizedDirection}
                          onChange={(e) =>
                            setSettings((s) => ({
                              ...s,
                              direction: e.target.value as 'target-ja' | 'ja-target',
                            }))
                          }
                        >
                          <option value="target-ja">{packMeta.targetToJaLabel}</option>
                          <option value="ja-target">{packMeta.jaToTargetLabel}</option>
                        </select>
                      </label>
                    )}
                    {settings.learningMode === 'rsvp' && (
                      <label className="controls-field">
                        <span>RSVP速度</span>
                        <select
                          value={String(settings.rsvpWpm)}
                          onChange={(e) => setSettings((s) => ({ ...s, rsvpWpm: Number(e.target.value) }))}
                        >
                          {[180, 240, 280, 340, 420, 500].map((w) => (
                            <option key={w} value={w}>
                              {w} WPM
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="controls-field">
                      <span>音声速度</span>
                      <select
                        value={String(settings.speechRate)}
                        onChange={(e) => setSettings((s) => ({ ...s, speechRate: Number(e.target.value) }))}
                      >
                        <option value="0.8">0.8x</option>
                        <option value="1">1.0x</option>
                        <option value="1.2">1.2x</option>
                      </select>
                    </label>
                    <label className="controls-field">
                      <span>出題数</span>
                      <select
                        value={String(settings.sessionSize)}
                        onChange={(e) => setSettings((s) => ({ ...s, sessionSize: Number(e.target.value) }))}
                      >
                        {[10, 20, 30, 50].map((n) => (
                          <option key={n} value={n}>
                            {n}問
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="row-between">
                    <div className="row" style={{ gap: 12 }}>
                      <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={Boolean(settings.autoSpeakModes?.[settings.learningMode])}
                          onChange={(e) =>
                            setSettings((s) => ({
                              ...s,
                              autoSpeakModes: { ...s.autoSpeakModes, [s.learningMode]: e.target.checked },
                            }))
                          }
                        />
                        <span>このモード出題時自動音声</span>
                      </label>
                      <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={settings.autoSpeakOnReveal}
                          onChange={(e) =>
                            setSettings((s) => ({ ...s, autoSpeakOnReveal: e.target.checked }))
                          }
                        />
                        <span>解答時自動音声</span>
                      </label>
                      <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={settings.swipeEnabled}
                          onChange={(e) => setSettings((s) => ({ ...s, swipeEnabled: e.target.checked }))}
                        />
                        <span>スワイプ</span>
                      </label>
                    </div>
                    <button className="btn" onClick={() => startSession()}>
                      セッション再開
                    </button>
                  </div>
                </div>
              )}

              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{ width: `${queue.length ? Math.round((qIndex / queue.length) * 100) : 0}%` }}
                />
              </div>

              {!queue.length ? (
                <div className="card" style={{ textAlign: 'center', padding: 28, display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center' }}>
                  <div style={{ fontSize: 14, color: 'var(--muted)' }}>
                    本日の復習期限カード・新規上限（本日新規 {introducedToday} /{' '}
                    {settings.dailyNewLimit >= 999 ? '∞' : settings.dailyNewLimit}語）に到達したか、該当カードがありません。
                  </div>
                  <button
                    className="btn btn-primary"
                    onClick={() => startSession(track, settings.learningMode, undefined, true)}
                  >
                    先取り復習・追加学習を始める（Ahead）
                  </button>
                </div>
              ) : qIndex >= queue.length ? (
                <div className="card" style={{ textAlign: 'center', padding: 28 }}>
                  <h2 style={{ margin: '0 0 12px', fontSize: 18, fontFamily: 'var(--font-serif)' }}>
                    セッション完了
                  </h2>
                  <div className="row" style={{ justifyContent: 'center', gap: 10, marginBottom: 16 }}>
                    <div className="subbox mono">Reviewed: {queue.length}</div>
                    <div className="subbox mono">Avg: {avgSec}s/card</div>
                    <div className="subbox mono">Weak/Slow: {sessionWeak.length}</div>
                    <div className="subbox mono">
                      Today New: {introducedToday}/{settings.dailyNewLimit >= 999 ? '∞' : settings.dailyNewLimit}
                    </div>
                  </div>
                  <div className="row" style={{ justifyContent: 'center' }}>
                    {sessionWeak.length > 0 && (
                      <button
                        className="btn"
                        onClick={() => startSession(track, settings.learningMode, sessionWeak)}
                      >
                        落とした・遅かった語だけ回す ({sessionWeak.length})
                      </button>
                    )}
                    <button className="btn btn-primary" onClick={() => startSession()}>
                      次のセッションへ
                    </button>
                  </div>
                </div>
              ) : currentItem ? (
                <>
                  <div
                    className="card stage"
                    onTouchStart={onTouchStart}
                    onTouchEnd={onTouchEnd}
                    onTouchCancel={onTouchCancel}
                  >
                    <div>
                      <div className="row-between mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
                        <div className="row" style={{ gap: 5 }}>
                          <span className="badge">{currentItem.source}</span>
                          <span className="badge">{currentItem.kind}</span>
                          {currentEntry.reinserted && <span className="badge badge-err">REINSERT</span>}
                          {currentWeakReason === 'slow' && (
                            <span className="badge badge-warn">
                              SLOW {((currentRec?.avgResponseMs || 0) / 1000).toFixed(1)}s
                            </span>
                          )}
                          {currentWeakReason === 'both' && <span className="badge badge-err">LAPSE + SLOW</span>}
                        </div>
                        <div className="row" style={{ gap: 8 }}>
                          <span>
                            {qIndex + 1} / {queue.length}
                          </span>
                          <button
                            className="btn"
                            onClick={() =>
                              speakText(
                                settings.learningMode === 'echo' ||
                                  settings.learningMode === 'rsvp' ||
                                  settings.learningMode === 'pattern' ||
                                  settings.learningMode === 'shadow'
                                  ? currentItem.example || currentItem.headword
                                  : revealed && currentItem.example
                                  ? `${currentItem.headword}${lang === 'zh' ? '。' : '. '}${currentItem.example}`
                                  : currentItem.headword,
                                settings.speechRate,
                                lang,
                                activeVoice
                              )
                            }
                          >
                            音声 [A]
                          </button>
                        </div>
                      </div>

                      {/* MODE 1: VOCAB */}
                      {settings.learningMode === 'vocab' && (
                        <div>
                          <div className="prompt-main">
                            {normalizedDirection === 'ja-target'
                              ? currentItem.meaningJa || currentItem.nuanceEn
                              : currentItem.headword}
                          </div>
                          <div style={{ fontSize: 12.5, color: 'var(--subtle)' }}>
                            {normalizedDirection === 'ja-target'
                              ? currentItem.register
                                ? `register: ${currentItem.register}`
                                : ''
                              : (currentItem.tags || []).slice(0, 3).map((t) => `#${t}`).join('  ')}
                          </div>
                        </div>
                      )}

                      {/* MODE 2: CLOZE */}
                      {settings.learningMode === 'cloze' && (
                        <div>
                          <div className="prompt-main" style={{ fontSize: 'clamp(19px, 4.4vw, 25px)' }}>
                            {(currentItem.cloze || '').split(/_{3,}/).map((seg, i, arr) => (
                              <React.Fragment key={i}>
                                {seg}
                                {i < arr.length - 1 && (
                                  <span className="cloze-blank">
                                    {revealed ? currentItem.clozeAnswer || currentItem.headword : '____'}
                                  </span>
                                )}
                              </React.Fragment>
                            ))}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                            文脈から最適な語・表現を想起してください
                          </div>
                        </div>
                      )}

                      {/* MODE 3: PATTERN */}
                      {settings.learningMode === 'pattern' && (
                        <div>
                          <div style={{ fontSize: 15, fontWeight: 600, marginTop: 12 }}>
                            {currentItem.meaningJa || currentItem.nuanceEn || currentItem.headword}
                          </div>
                          {patternPuzzle ? (
                            <>
                              <div style={{ fontSize: 12, color: 'var(--subtle)', marginTop: 2 }}>
                                語順チャンクをタップして文を組み立ててください（頭の中で構成して即判定も可）
                              </div>

                              <div className="pattern-tray">
                                {patternSelected.length === 0 ? (
                                  <span style={{ fontSize: 12, color: 'var(--subtle)' }}>
                                    下のチャンクをタップして並べる…
                                  </span>
                                ) : (
                                  patternSelected.map((tile) => (
                                    <button
                                      key={tile.id}
                                      className="pattern-tile placed"
                                      onClick={() =>
                                        setPatternSelected((prev) => prev.filter((t) => t.id !== tile.id))
                                      }
                                    >
                                      {tile.text}
                                    </button>
                                  ))
                                )}
                              </div>

                              <div className="row-between" style={{ marginTop: 6 }}>
                                <div className="row">
                                  {patternComplete && (
                                    <span className={`badge ${patternExact ? 'badge-ok' : 'badge-warn'}`}>
                                      {patternExact ? '完全一致 — 自己判定へ' : '語順差分あり — 解答で確認'}
                                    </span>
                                  )}
                                </div>
                                {patternSelected.length > 0 && (
                                  <button className="btn" onClick={() => setPatternSelected([])}>
                                    クリア
                                  </button>
                                )}
                              </div>

                              <div className="pattern-bank">
                                {patternPuzzle.shuffled.map((tile) => {
                                  const used = patternSelected.some((s) => s.id === tile.id);
                                  return (
                                    <button
                                      key={tile.id}
                                      className={`pattern-tile ${used ? 'used' : ''}`}
                                      onClick={() => {
                                        if (!used) setPatternSelected((prev) => [...prev, tile]);
                                      }}
                                    >
                                      {tile.text}
                                    </button>
                                  );
                                })}
                              </div>
                            </>
                          ) : (
                            <div className="subbox" style={{ marginTop: 12, color: 'var(--subtle)' }}>
                              この文は短いため頭の中で語順を構成し、そのまま解答を確認してください。
                            </div>
                          )}
                        </div>
                      )}

                      {/* MODE 4: ECHO */}
                      {settings.learningMode === 'echo' && (
                        <div style={{ padding: '16px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <div className="row">
                            <button
                              className="btn btn-primary"
                              style={{ padding: '11px 16px', fontSize: 13 }}
                              onClick={() =>
                                speakText(
                                  currentItem.example || currentItem.headword,
                                  settings.speechRate,
                                  lang,
                                  activeVoice
                                )
                              }
                            >
                              もう一度聴く ({settings.speechRate}x) [A]
                            </button>
                            <button
                              className="btn"
                              style={{ padding: '11px 14px', fontSize: 13 }}
                              onClick={() =>
                                speakStepUp(currentItem.example || currentItem.headword, lang, activeVoice)
                              }
                            >
                              0.8x → 1.0x 連続再生
                            </button>
                          </div>
                          <p style={{ fontSize: 13, color: 'var(--subtle)', margin: 0 }}>
                            音だけを聴いて頭の中（または口頭）で再構成してから解答を開いてください。
                          </p>
                        </div>
                      )}

                      {/* MODE 5: SHADOW */}
                      {settings.learningMode === 'shadow' && (
                        <div style={{ padding: '14px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <div className="row-between">
                            <div className="row">
                              <button
                                className={`chip ${settings.shadowShowScript ? 'active' : ''}`}
                                onClick={() => setSettings((s) => ({ ...s, shadowShowScript: true }))}
                              >
                                Scripted（文字あり）
                              </button>
                              <button
                                className={`chip ${!settings.shadowShowScript ? 'active' : ''}`}
                                onClick={() => setSettings((s) => ({ ...s, shadowShowScript: false }))}
                              >
                                Blind（音声のみ）
                              </button>
                            </div>
                            <span
                              className={`badge mono ${shadowReps >= 5 ? 'badge-ok' : ''}`}
                              title="SLA研究（Shiki et al.）では1文4〜5回で再現精度がプラトーに達します"
                            >
                              Rep {shadowReps} / 5
                            </span>
                          </div>

                          {settings.shadowShowScript && !revealed && (
                            <div className="subbox" style={{ fontFamily: 'var(--font-serif)', fontSize: 17 }}>
                              {currentItem.example || currentItem.headword}
                            </div>
                          )}

                          <div className="row">
                            <button
                              className="btn btn-primary"
                              style={{ padding: '10px 14px', fontSize: 13 }}
                              onClick={() => {
                                setShadowReps((r) => r + 1);
                                speakText(
                                  currentItem.example || currentItem.headword,
                                  settings.speechRate,
                                  lang,
                                  activeVoice
                                );
                              }}
                            >
                              モデル音声 ({settings.speechRate}x) [A]
                            </button>
                            <button
                              className="btn"
                              style={{ padding: '10px 13px', fontSize: 13 }}
                              onClick={() => {
                                setShadowReps((r) => r + 1);
                                speakStepUp(currentItem.example || currentItem.headword, lang, activeVoice);
                              }}
                            >
                              0.8x → 1.0x
                            </button>
                            <button
                              className={`btn ${isRecording ? 'btn-danger' : ''}`}
                              style={{ padding: '10px 14px', fontSize: 13 }}
                              onClick={() => void toggleShadowRecord()}
                            >
                              {isRecording ? '■ 録音停止 [R]' : '● 録音比較 [R]'}
                            </button>
                            {recordedUrl && (
                              <button
                                className="btn"
                                style={{ padding: '10px 13px', fontSize: 13 }}
                                onClick={playRecordedAudio}
                              >
                                ▶ 自分の音声
                              </button>
                            )}
                          </div>

                          <p style={{ fontSize: 12.5, color: 'var(--subtle)', margin: 0 }}>
                            まず Scripted（文字あり）でリズム・声調を掴み、慣れたら Blind（音声のみ）で4〜5回重ねて発話してください。
                          </p>
                          {micNote && (
                            <div className="subbox" style={{ color: 'var(--hard)' }}>
                              {micNote}
                            </div>
                          )}
                        </div>
                      )}

                      {/* MODE 6: RSVP */}
                      {settings.learningMode === 'rsvp' && (
                        <div>
                          <div className="rsvp-stage">
                            <div className="rsvp-chunk">{rsvpChunks[rsvpIdx] || ''}</div>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--subtle)', marginTop: 8 }}>
                              chunk {Math.min(rsvpIdx + 1, rsvpChunks.length)} / {rsvpChunks.length} ·{' '}
                              {settings.rsvpWpm} WPM
                            </div>
                          </div>
                          <div className="row" style={{ justifyContent: 'center' }}>
                            <button
                              className="btn"
                              onClick={() => {
                                setRsvpIdx((i) => Math.max(0, i - 1));
                                setRsvpPlaying(false);
                              }}
                            >
                              ◀ 1チャンク戻る
                            </button>
                            <button
                              className="btn btn-primary"
                              onClick={() => {
                                if (rsvpIdx >= rsvpChunks.length - 1) setRsvpIdx(0);
                                setRsvpPlaying((p) => !p);
                              }}
                            >
                              {rsvpPlaying
                                ? '一時停止'
                                : rsvpIdx >= rsvpChunks.length - 1
                                ? '最初から再生'
                                : '再生'}
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Hint */}
                      {hintLevel > 0 && !revealed && (
                        <div className="subbox" style={{ marginTop: 12 }}>
                          <div>
                            Hint 1:{' '}
                            {settings.learningMode === 'echo' || settings.learningMode === 'shadow'
                              ? lang === 'zh'
                                ? `${(currentItem.example || currentItem.headword).slice(0, 6)}…`
                                : `${(currentItem.example || currentItem.headword).split(' ').slice(0, 3).join(' ')} …`
                              : settings.learningMode === 'pattern' && patternPuzzle
                              ? `先頭チャンク: ${patternPuzzle.chunks[0]}`
                              : (currentItem.collocations && currentItem.collocations[0]) ||
                                (currentItem.paraphrase && currentItem.paraphrase[0]) ||
                                currentItem.register ||
                                ''}
                          </div>
                          {hintLevel >= 2 && (
                            <div style={{ marginTop: 4 }}>
                              Hint 2:{' '}
                              {settings.learningMode === 'cloze'
                                ? `${(currentItem.clozeAnswer || currentItem.headword).slice(0, 2)}…`
                                : currentItem.example || currentItem.headword.slice(0, 2) + '…'}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Optional Type Input */}
                      {settings.judgeMode === 'type' &&
                        (settings.learningMode === 'vocab' || settings.learningMode === 'cloze') && (
                          <div style={{ marginTop: 12 }}>
                            <input
                              type="text"
                              value={typed}
                              onChange={(e) => setTyped(e.target.value)}
                              placeholder={packMeta.typePlaceholder}
                              style={{ width: '100%', padding: '9px 12px', fontSize: 14 }}
                            />
                            {typeMatch && (
                              <div className="mono" style={{ fontSize: 12, marginTop: 6, color: 'var(--accent)' }}>
                                {typeMatch}
                              </div>
                            )}
                          </div>
                        )}

                      {/* REVEAL AREA */}
                      {revealed && (
                        <div className="reveal-box">
                          <div>
                            <div className="row-between">
                              <span className="kicker">Answer · {packMeta.phoneticsLabel}</span>
                              <div className="row" style={{ gap: 6 }}>
                                {hintLevel > 0 && (
                                  <span className="badge badge-warn mono">ヒント{hintLevel}使用</span>
                                )}
                                {settings.showLatencyFeedback &&
                                  revealElapsedMs !== null &&
                                  revealLatencyBand &&
                                  hintLevel === 0 && (
                                    <span
                                      className={`badge mono ${
                                        revealLatencyBand === 'reflex'
                                          ? 'badge-ok'
                                          : revealLatencyBand === 'slow'
                                          ? 'badge-warn'
                                          : ''
                                      }`}
                                    >
                                      {(revealElapsedMs / 1000).toFixed(1)}s{' '}
                                      {revealLatencyBand === 'reflex'
                                        ? '即答反射'
                                        : revealLatencyBand === 'slow'
                                        ? '遅延・要強化'
                                        : '意識想起'}
                                    </span>
                                  )}
                                {settings.swipeEnabled && (
                                  <span className="mono" style={{ fontSize: 10, color: 'var(--subtle)' }}>
                                    ← Again / Good →
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="row" style={{ alignItems: 'baseline', gap: 10, marginTop: 4 }}>
                              <span style={{ fontSize: 20, fontWeight: 700, fontFamily: 'var(--font-serif)' }}>
                                {settings.learningMode === 'echo' ||
                                settings.learningMode === 'rsvp' ||
                                settings.learningMode === 'pattern' ||
                                settings.learningMode === 'shadow'
                                  ? currentItem.example || currentItem.headword
                                  : currentItem.headword}
                              </span>
                              {currentItem.ipa && (
                                <span className="mono" style={{ fontSize: 14, color: 'var(--muted)' }}>
                                  {currentItem.ipa}
                                </span>
                              )}
                              {currentItem.stress &&
                                (lang === 'zh' ? (
                                  renderChineseTones(currentItem.stress)
                                ) : (
                                  <span className="badge mono" style={{ fontSize: 12 }}>
                                    {renderEnglishStress(currentItem.stress)}
                                  </span>
                                ))}
                            </div>
                            {!((settings.learningMode === 'echo' || settings.learningMode === 'shadow') &&
                              settings.echoHideJa) &&
                              currentItem.meaningJa && (
                                <div style={{ fontSize: 15, marginTop: 4 }}>{currentItem.meaningJa}</div>
                              )}
                            {currentItem.clozeNote && settings.learningMode === 'cloze' && (
                              <div style={{ fontSize: 12, color: 'var(--accent)', marginTop: 4 }}>
                                {currentItem.clozeNote}
                              </div>
                            )}
                            {currentItem.nuanceEn && (
                              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                                {currentItem.nuanceEn}
                              </div>
                            )}
                          </div>

                          {currentItem.connectedSpeech && (
                            <div className="subbox mono" style={{ fontSize: 11 }}>
                              <strong style={{ color: 'var(--accent)', marginRight: 6 }}>
                                {packMeta.connectedSpeechLabel}
                              </strong>
                              {currentItem.connectedSpeech}
                            </div>
                          )}

                          {currentItem.collocations?.length || currentItem.paraphrase?.length ? (
                            <div className="grid-2">
                              {currentItem.collocations && currentItem.collocations.length > 0 && (
                                <div className="subbox">
                                  <div className="mono" style={{ fontSize: 10, color: 'var(--subtle)', marginBottom: 4 }}>
                                    COLLOCATIONS / SLOTS
                                  </div>
                                  {currentItem.collocations.map((c, i) => (
                                    <div key={i}>• {c}</div>
                                  ))}
                                </div>
                              )}
                              {currentItem.paraphrase && currentItem.paraphrase.length > 0 && (
                                <div className="subbox">
                                  <div className="mono" style={{ fontSize: 10, color: 'var(--subtle)', marginBottom: 4 }}>
                                    PARAPHRASE / SIMILAR
                                  </div>
                                  {currentItem.paraphrase.map((p, i) => (
                                    <div key={i}>• {p}</div>
                                  ))}
                                </div>
                              )}
                            </div>
                          ) : null}

                          {currentItem.contrast && currentItem.contrast.length > 0 && (
                            <div className="contrast-box">
                              <strong className="mono" style={{ fontSize: 10, color: 'var(--accent)', marginRight: 6 }}>
                                CONTRAST
                              </strong>
                              {currentItem.contrast.join(' / ')}
                            </div>
                          )}

                          {settings.learningMode !== 'echo' &&
                            settings.learningMode !== 'rsvp' &&
                            settings.learningMode !== 'pattern' &&
                            settings.learningMode !== 'shadow' &&
                            currentItem.example && (
                              <div style={{ fontSize: 13, fontStyle: 'italic', color: 'var(--muted)' }}>
                                &ldquo;{currentItem.example}&rdquo;
                              </div>
                            )}
                        </div>
                      )}
                    </div>

                    <div className="kbd-footer mono">
                      <span>[Space] 表示</span>
                      <span>[1-4] 判定</span>
                      <span>[H] ヒント</span>
                      <span>[A] 音声</span>
                      {settings.learningMode === 'shadow' && <span>[R] 録音</span>}
                    </div>
                  </div>

                  {/* Sticky Thumb Dock */}
                  <div className="thumb-dock">
                    <div className="thumb-dock-inner">
                      {!revealed ? (
                        <div className="row" style={{ gap: 8 }}>
                          <button className="btn" onClick={() => setHintLevel((h) => Math.min(2, h + 1))}>
                            Hint [H]
                          </button>
                          <button className="btn btn-primary" style={{ flex: 1 }} onClick={handleReveal}>
                            表示して判定 [Space]
                          </button>
                        </div>
                      ) : settings.scale === '2' ? (
                        <div className="rate-grid-2">
                          <button className="btn-rate again" onClick={() => handleRate('again')}>
                            Again <small>2問後 [1]</small>
                          </button>
                          <button className="btn-rate good" onClick={() => handleRate('good')}>
                            Good <small>次へ進む [3]</small>
                          </button>
                        </div>
                      ) : (
                        <div className="rate-grid-4">
                          <button className="btn-rate again" onClick={() => handleRate('again')}>
                            Again <small>2問後 [1]</small>
                          </button>
                          <button className="btn-rate hard" onClick={() => handleRate('hard')}>
                            Hard <small>4問後 [2]</small>
                          </button>
                          <button className="btn-rate good" onClick={() => handleRate('good')}>
                            Good <small>+1段 [3]</small>
                          </button>
                          <button className="btn-rate easy" onClick={() => handleRate('easy')}>
                            Easy <small>+2段 [4]</small>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              ) : null}
            </>
          )}

          {/* ===================== VIEW 2: IMMERSE (PHASE 4 + v6.1) ===================== */}
          {view === 'immerse' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="row-between">
                  <div>
                    <div className="kicker">Comprehensible Input · i+1</div>
                    <strong style={{ fontSize: 15 }}>Immersion Reader（記事・SRT/VTT字幕マイニング）</strong>
                  </div>
                  <button
                    className="btn"
                    onClick={() => {
                      const sample = SAMPLE_IMMERSION[lang];
                      setActiveDocId(null);
                      setImmRawText(sample);
                      setImmSubmitted(sample);
                      setImmTitle(lang === 'zh' ? 'サンプル字幕（ビジネス中国語）' : 'Sample SRT (Executive Briefing)');
                      setSelectedImm(null);
                    }}
                  >
                    サンプル読込
                  </button>
                </div>
                <input
                  type="text"
                  value={immTitle}
                  onChange={(e) => setImmTitle(e.target.value)}
                  placeholder="記事・字幕タイトル（保存用・任意）"
                />
                <textarea
                  rows={5}
                  value={immRawText}
                  onChange={(e) => setImmRawText(e.target.value)}
                  placeholder={
                    lang === 'zh'
                      ? '中国語の記事・ドラマ字幕（SRT / VTT対応）を貼り付け...'
                      : '英語の記事・TED/ドラマ字幕（SRT / VTT対応）を貼り付け...'
                  }
                />
                <div className="row-between">
                  <div className="row">
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        setImmSubmitted(immRawText);
                        setSelectedImm(null);
                      }}
                    >
                      解析して読む
                    </button>
                    {immersionAnalysis && immersionAnalysis.sentences.length > 0 && (
                      <>
                        <button className="btn" onClick={() => handleSaveImmersionDoc(false)}>
                          {activeDocId ? '記事を更新' : '記事を保存'}
                        </button>
                        {activeDocId && (
                          <button className="btn" onClick={() => handleSaveImmersionDoc(true)}>
                            新規保存
                          </button>
                        )}
                      </>
                    )}
                    {immSubmitted && (
                      <button
                        className="btn"
                        onClick={() => {
                          setActiveDocId(null);
                          setImmRawText('');
                          setImmSubmitted('');
                          setImmTitle('');
                          setSelectedImm(null);
                        }}
                      >
                        クリア
                      </button>
                    )}
                  </div>
                  {immersionAnalysis && immersionAnalysis.sentences.length > 0 && (
                    <div className="row">
                      <button className="btn" onClick={() => handleAddImmersionDeck('rsvp')}>
                        RSVP教材へ ({immersionAnalysis.sentences.length}文)
                      </button>
                      <button className="btn" onClick={() => handleAddImmersionDeck('shadow')}>
                        Shadow教材へ
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {immersionAnalysis && immersionAnalysis.sentences.length > 0 && immersionBand && (
                <>
                  {/* Strict Nation 95-98% Lexical Coverage */}
                  <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="row-between">
                      <div className="row" style={{ gap: 8 }}>
                        <strong style={{ fontSize: 13 }}>厳格既知率（{packMeta.shortLabel}）</strong>
                        <span
                          className={`badge ${
                            immersionBand.level === 'optimal' || immersionBand.level === 'sweet_spot'
                              ? 'badge-ok'
                              : immersionBand.level === 'stretch'
                              ? 'badge-warn'
                              : 'badge-err'
                          }`}
                        >
                          {immersionBand.label}
                        </span>
                      </div>
                      <span className="mono" style={{ fontSize: 13, color: 'var(--accent)', fontWeight: 700 }}>
                        {immersionAnalysis.stats.strictCoveragePct.toFixed(1)}% ({immersionAnalysis.stats.totalTokens} tokens)
                      </span>
                    </div>
                    <div className="stacked-bar">
                      <div
                        className="bar-seg mastered"
                        style={{
                          width: pctWidth(
                            immersionAnalysis.stats.masteredCount + immersionAnalysis.stats.learningCount,
                            immersionAnalysis.stats.totalTokens
                          ),
                        }}
                      />
                      <div
                        className="bar-seg again"
                        style={{
                          width: pctWidth(immersionAnalysis.stats.weakCount, immersionAnalysis.stats.totalTokens),
                        }}
                      />
                      <div
                        className="bar-seg unseen"
                        style={{
                          width: pctWidth(immersionAnalysis.stats.unseenCount, immersionAnalysis.stats.totalTokens),
                        }}
                      />
                    </div>
                    <div className="row mono" style={{ fontSize: 11, color: 'var(--subtle)', gap: 10 }}>
                      <span>既知: {immersionAnalysis.stats.knownCount}</span>
                      <span style={{ color: 'var(--again)' }}>弱点(除外): {immersionAnalysis.stats.weakCount}</span>
                      <span style={{ color: 'var(--accent)' }}>未知: {immersionAnalysis.stats.unseenCount}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>{immersionBand.guidance}</div>

                    {/* Deduplicated Unseen Mining Strip */}
                    {topUnseenTokens.length > 0 && (
                      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, marginTop: 2 }}>
                        <div className="mono" style={{ fontSize: 10, color: 'var(--subtle)', marginBottom: 6 }}>
                          主な未知語（タップで即SRSカード化・重複防止）
                        </div>
                        <div className="row" style={{ gap: 5 }}>
                          {topUnseenTokens.map((u, idx) => {
                            const added = customHeadwordSet.has(u.text.trim().toLowerCase());
                            return (
                              <button
                                key={idx}
                                className={`chip ${added ? 'active' : ''}`}
                                disabled={added}
                                onClick={() => addMinedCard(u.text, u.sentenceText, '')}
                              >
                                {added ? `✓ ${u.text}` : `+ ${u.text}`}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Interactive Token Reader */}
                  <div className="immersion-reader">
                    {immersionAnalysis.sentences.map((sent) => (
                      <div key={sent.index} className="imm-sentence">
                        {sent.tokens.map((tok, ti) =>
                          tok.isWord ? (
                            <button
                              key={ti}
                              type="button"
                              className={`imm-token ${tok.status} ${
                                selectedImm?.sentenceIndex === sent.index && selectedImm?.tokenIndex === ti
                                  ? 'selected'
                                  : ''
                              }`}
                              onClick={() => {
                                setSelectedImm({
                                  sentenceIndex: sent.index,
                                  tokenIndex: ti,
                                  token: tok,
                                  sentenceText: sent.text,
                                });
                                setImmMeaningInput(tok.item?.meaningJa || '');
                              }}
                            >
                              {tok.text}
                            </button>
                          ) : (
                            <React.Fragment key={ti}>{tok.text}</React.Fragment>
                          )
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* Saved Immersion Library (Memoized + 2-tap delete) */}
              {langSavedDocs.length > 0 && (
                <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="row-between">
                    <strong style={{ fontSize: 13 }}>保存済み記事・字幕（{langSavedDocs.length}件）</strong>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
                      学習進捗に応じて既知率が自動更新
                    </span>
                  </div>
                  {langSavedDocs.map((doc) => {
                    const liveStats = savedDocStatsMap.get(doc.id);
                    const livePct = liveStats ? liveStats.strictCoveragePct : doc.initialCoveragePct;
                    const delta = Math.round((livePct - doc.initialCoveragePct) * 10) / 10;
                    const delKey = `del_doc_${doc.id}`;
                    return (
                      <div
                        key={doc.id}
                        className="row-between"
                        style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}
                      >
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>
                            {doc.title} {activeDocId === doc.id && <span className="badge">編集中</span>}
                          </div>
                          <div className="mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
                            {doc.createdAt.slice(0, 10)} · 厳格既知率 {livePct.toFixed(1)}%
                            {delta > 0 ? ` (+${delta.toFixed(1)}%)` : ''}
                          </div>
                        </div>
                        <div className="row">
                          <button
                            className="btn"
                            onClick={() => {
                              setActiveDocId(doc.id);
                              setImmTitle(doc.title);
                              setImmRawText(doc.rawText);
                              setImmSubmitted(doc.rawText);
                              setSelectedImm(null);
                              notify(`「${doc.title}」を開きました`);
                            }}
                          >
                            開く
                          </button>
                          <button
                            className={`btn ${armedKey === delKey ? 'btn-danger' : ''}`}
                            style={{ color: 'var(--again)' }}
                            onClick={() =>
                              armOrRun(delKey, () => {
                                setSavedImmersion((prev) => prev.filter((d) => d.id !== doc.id));
                                if (activeDocId === doc.id) setActiveDocId(null);
                                notify('保存記事を削除しました');
                              })
                            }
                          >
                            {armedKey === delKey ? '本当に削除？' : '削除'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Bottom Token Drawer */}
              {selectedImm && (
                <div className="imm-drawer" role="dialog" aria-label="Token inspector">
                  <div className="imm-drawer-inner">
                    <div className="row-between">
                      <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                        <strong style={{ fontSize: 18, fontFamily: 'var(--font-serif)' }}>
                          {selectedImm.token.text}
                        </strong>
                        <span className={`badge ${selectedImm.token.status === 'weak' ? 'badge-err' : ''}`}>
                          {selectedImm.token.status}
                        </span>
                        {selectedImm.token.item?.ipa && (
                          <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                            {selectedImm.token.item.ipa}
                          </span>
                        )}
                      </div>
                      <button className="btn" onClick={() => setSelectedImm(null)}>
                        閉じる
                      </button>
                    </div>

                    {selectedImm.token.item?.meaningJa && (
                      <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                        登録済み訳: {selectedImm.token.item.meaningJa}
                      </div>
                    )}
                    {existingHeadwordSet.has(selectedImm.token.text.trim().toLowerCase()) && (
                      <div className="mono" style={{ fontSize: 11, color: 'var(--hard)' }}>
                        ※ この見出し語はすでに収録済みです（別例文の穴埋めとして追加したい場合のみ登録してください）
                      </div>
                    )}

                    <div className="subbox" style={{ fontSize: 12.5 }}>
                      {selectedImm.sentenceText}
                    </div>

                    <input
                      type="text"
                      value={immMeaningInput}
                      onChange={(e) => setImmMeaningInput(e.target.value)}
                      placeholder="日本語訳・ニュアンスメモ（任意）"
                      style={{ width: '100%' }}
                    />

                    <div className="row">
                      <button
                        className="btn"
                        onClick={() => speakText(selectedImm.sentenceText, settings.speechRate, lang, activeVoice)}
                      >
                        この文を読み上げ
                      </button>
                      <button className="btn btn-primary" style={{ flex: 1 }} onClick={handleAddImmersionWord}>
                        穴埋めSRSカードに追加
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ===================== VIEW 3: STATS (PHASE 5) ===================== */}
          {view === 'stats' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="stats-grid">
                <div className="stat-card">
                  <div className="stat-value">{masteryPct}%</div>
                  <div className="stat-label">
                    定着率 ({analytics.masteryBands.mastered} / {analytics.totalItems})
                  </div>
                </div>
                <div className="stat-card">
                  <div className="stat-value">
                    {analytics.velocity.avgResponseMs
                      ? `${(analytics.velocity.avgResponseMs / 1000).toFixed(1)}s`
                      : '--'}
                  </div>
                  <div className="stat-label">平均反応速度</div>
                </div>
                <div className="stat-card">
                  <div className="stat-value">
                    {analytics.velocity.medianResponseMs
                      ? `${(analytics.velocity.medianResponseMs / 1000).toFixed(1)}s`
                      : '--'}
                  </div>
                  <div className="stat-label">中央値レスポンス</div>
                </div>
                <div className="stat-card">
                  <div className="stat-value">{analytics.dueCount}</div>
                  <div className="stat-label">要復習 (Due)</div>
                </div>
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="row-between">
                  <strong style={{ fontSize: 13 }}>定着ステージ分布（{packMeta.label}）</strong>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
                    学習済 {analytics.seenCount} / {analytics.totalItems} · 本日新規 {introducedToday}
                  </span>
                </div>
                <div className="stacked-bar">
                  <div
                    className="bar-seg mastered"
                    style={{ width: pctWidth(analytics.masteryBands.mastered, analytics.totalItems) }}
                  />
                  <div
                    className="bar-seg consolidating"
                    style={{ width: pctWidth(analytics.masteryBands.consolidating, analytics.totalItems) }}
                  />
                  <div
                    className="bar-seg weak"
                    style={{ width: pctWidth(analytics.masteryBands.learning, analytics.totalItems) }}
                  />
                  <div
                    className="bar-seg unseen"
                    style={{ width: pctWidth(analytics.masteryBands.unseen, analytics.totalItems) }}
                  />
                </div>
                <div className="row mono" style={{ fontSize: 11, color: 'var(--subtle)', gap: 12 }}>
                  <span style={{ color: 'var(--good)' }}>定着(step≥4): {analytics.masteryBands.mastered}</span>
                  <span style={{ color: 'var(--easy)' }}>
                    強化中(step 2-3): {analytics.masteryBands.consolidating}
                  </span>
                  <span style={{ color: 'var(--hard)' }}>初期(step 0-1): {analytics.masteryBands.learning}</span>
                  <span>未学習: {analytics.masteryBands.unseen}</span>
                </div>
              </div>

              <div className="grid-2">
                <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <strong style={{ fontSize: 13 }}>想起スピード分布（2秒反射基準）</strong>
                  <div className="stacked-bar">
                    <div
                      className="bar-seg mastered"
                      style={{ width: pctWidth(analytics.velocity.fastCount, velocityTotal) }}
                    />
                    <div
                      className="bar-seg consolidating"
                      style={{ width: pctWidth(analytics.velocity.mediumCount, velocityTotal) }}
                    />
                    <div
                      className="bar-seg again"
                      style={{ width: pctWidth(analytics.velocity.slowCount, velocityTotal) }}
                    />
                  </div>
                  <div className="row mono" style={{ fontSize: 11, color: 'var(--subtle)', gap: 10 }}>
                    <span style={{ color: 'var(--good)' }}>
                      即答(&lt;{FAST_RESPONSE_THRESHOLD_MS / 1000}s): {analytics.velocity.fastCount}
                    </span>
                    <span>標準: {analytics.velocity.mediumCount}</span>
                    <span style={{ color: 'var(--again)' }}>
                      遅延(≥{settings.slowThresholdMs / 1000}s): {analytics.velocity.slowCount}
                    </span>
                  </div>
                </div>

                <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="row-between">
                    <strong style={{ fontSize: 13 }}>弱点の内訳</strong>
                    <span className="badge badge-err mono">計 {analytics.weakBreakdown.total}</span>
                  </div>
                  <div className="row mono" style={{ fontSize: 11, color: 'var(--subtle)', gap: 10 }}>
                    <span>誤答のみ: {analytics.weakBreakdown.lapseOnly}</span>
                    <span>遅延のみ: {analytics.weakBreakdown.slowOnly}</span>
                    <span style={{ color: 'var(--again)' }}>両方: {analytics.weakBreakdown.both}</span>
                  </div>
                  {analytics.weakBreakdown.total > 0 && (
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        setTrack('weak');
                        setView('drill');
                      }}
                    >
                      Weakトラックで集中復習 ({analytics.weakBreakdown.total})
                    </button>
                  )}
                </div>
              </div>

              <div className="card">
                <div className="row-between">
                  <strong style={{ fontSize: 13 }}>直近7日間の復習数</strong>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
                    連続日数ペナルティなし
                  </span>
                </div>
                <div className="day-bars">
                  {analytics.recent7Days.map((d) => {
                    const heightPct = d.reviewedCount
                      ? Math.max(10, Math.round((d.reviewedCount / maxDayCount) * 100))
                      : 0;
                    return (
                      <div key={d.date} className="day-col" title={`${d.date}: ${d.reviewedCount}件`}>
                        <span className="mono" style={{ fontSize: 10, color: 'var(--subtle)' }}>
                          {d.reviewedCount || ''}
                        </span>
                        <div className="day-bar-wrap">
                          <div
                            className={`day-bar ${d.reviewedCount === 0 ? 'empty' : ''}`}
                            style={{ height: d.reviewedCount ? `${heightPct}%` : '4px' }}
                          />
                        </div>
                        <span className="mono" style={{ fontSize: 10, color: 'var(--subtle)' }}>
                          {d.date.slice(5)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="card">
                <strong style={{ fontSize: 13 }}>トラック別進捗</strong>
                <div style={{ marginTop: 6 }}>
                  {analytics.trackBreakdown.map((t) => (
                    <div key={t.trackId} className="track-meter">
                      <div className="track-meter-head">
                        <span>{t.label}</span>
                        <span className="mono" style={{ color: 'var(--subtle)' }}>
                          定着 {t.mastered} / 学習済 {t.seen} / 全 {t.total}
                          {t.avgResponseMs ? ` · ${(t.avgResponseMs / 1000).toFixed(1)}s` : ''}
                        </span>
                      </div>
                      <div className="stacked-bar">
                        <div className="bar-seg mastered" style={{ width: pctWidth(t.mastered, t.total) }} />
                        <div
                          className="bar-seg consolidating"
                          style={{ width: pctWidth(Math.max(0, t.seen - t.mastered), t.total) }}
                        />
                        <div
                          className="bar-seg unseen"
                          style={{ width: pctWidth(Math.max(0, t.total - t.seen), t.total) }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* ===================== VIEW 4: LIBRARY ===================== */}
          {view === 'library' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <section className="chip-rail" aria-label="Library tracks">
                {trackButtons.map((t) => (
                  <button
                    key={t.id}
                    className={`chip ${track === t.id && libFilter !== 'custom' ? 'active' : ''}`}
                    onClick={() => {
                      setTrack(t.id);
                      setLibLimit(120);
                      if (libFilter === 'custom') setLibFilter('all');
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </section>
              <div className="row">
                <input
                  type="search"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setLibLimit(120);
                  }}
                  placeholder="単語・ピンイン/発音・意味・タグで検索..."
                  style={{ flex: 1, minWidth: 180, padding: '8px 10px' }}
                />
                <select
                  value={libFilter}
                  onChange={(e) => {
                    setLibFilter(e.target.value as typeof libFilter);
                    setLibLimit(120);
                  }}
                >
                  <option value="all">すべて</option>
                  <option value="custom">自作 / Immersion ({langCustomItems.length})</option>
                  <option value="due">復習期限 (Due)</option>
                  <option value="weak">弱点 (誤答/遅延)</option>
                  <option value="slow">反応遅延 (≥{settings.slowThresholdMs / 1000}s)</option>
                  <option value="unseen">未学習</option>
                </select>
                <button className="btn" onClick={handleExportBackup}>
                  JSON書出
                </button>
                <button className="btn" onClick={() => restoreInputRef.current?.click()}>
                  JSON復元
                </button>
              </div>
              <div className="mono" style={{ fontSize: 12, color: 'var(--subtle)' }}>
                {packMeta.label} · {Math.min(libLimit, libraryItems.length)} / {libraryItems.length} items
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {libraryItems.slice(0, libLimit).map((it) => {
                  const p = getRec(it.id);
                  const reason = getWeakReason(p, settings.slowThresholdMs);
                  const isCustom = customIdSet.has(it.id);
                  const delKey = `del_card_${it.id}`;
                  return (
                    <div key={it.id} className="card" style={{ padding: 12 }}>
                      <div className="row-between">
                        <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                          <strong style={{ fontFamily: 'var(--font-serif)', fontSize: 15 }}>{it.headword}</strong>
                          {it.ipa && (
                            <span className="mono" style={{ fontSize: 12, color: 'var(--subtle)' }}>
                              {it.ipa}
                            </span>
                          )}
                          {it.stress &&
                            (lang === 'zh' ? (
                              renderChineseTones(it.stress)
                            ) : (
                              <span className="mono" style={{ fontSize: 11 }}>
                                {renderEnglishStress(it.stress)}
                              </span>
                            ))}
                        </div>
                        <div className="row mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
                          {reason === 'slow' && <span className="badge badge-warn">SLOW</span>}
                          {reason === 'both' && <span className="badge badge-err">WEAK</span>}
                          <span>
                            {it.source} ·{' '}
                            {p
                              ? `step ${p.intervalStep} · ${((p.avgResponseMs || 0) / 1000).toFixed(1)}s`
                              : 'unseen'}
                          </span>
                        </div>
                      </div>
                      {it.meaningJa && (
                        <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>{it.meaningJa}</div>
                      )}
                      {isCustom && (
                        <div className="card-actions">
                          <button
                            className="btn"
                            onClick={() => setEditingItem({ ...it, _origHeadword: it.headword })}
                          >
                            編集
                          </button>
                          <button
                            className={`btn ${armedKey === delKey ? 'btn-danger' : ''}`}
                            style={{ color: 'var(--again)' }}
                            onClick={() => armOrRun(delKey, () => handleDeleteCustomItem(it.id))}
                          >
                            {armedKey === delKey ? '本当に削除？' : '削除'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {libraryItems.length > libLimit && (
                <div className="row-between card" style={{ padding: 12 }}>
                  <span className="mono" style={{ fontSize: 12, color: 'var(--subtle)' }}>
                    {libLimit} / {libraryItems.length} 件を表示中
                  </span>
                  <button className="btn" onClick={() => setLibLimit((n) => n + 120)}>
                    さらに120件を表示
                  </button>
                </div>
              )}

              {/* Custom Card Editor Drawer */}
              {editingItem && (
                <div className="imm-drawer" role="dialog" aria-label="Edit custom card">
                  <div className="imm-drawer-inner">
                    <div className="row-between">
                      <strong>カスタムカード編集</strong>
                      <button className="btn" onClick={() => setEditingItem(null)}>
                        閉じる
                      </button>
                    </div>
                    <div className="controls-grid">
                      <label className="controls-field">
                        <span>見出し語</span>
                        <input
                          type="text"
                          value={editingItem.headword}
                          onChange={(e) => setEditingItem({ ...editingItem, headword: e.target.value })}
                        />
                      </label>
                      <label className="controls-field">
                        <span>{packMeta.phoneticsLabel}</span>
                        <input
                          type="text"
                          value={editingItem.ipa || ''}
                          onChange={(e) => setEditingItem({ ...editingItem, ipa: e.target.value })}
                        />
                      </label>
                      <label className="controls-field">
                        <span>日本語訳・メモ</span>
                        <input
                          type="text"
                          value={editingItem.meaningJa}
                          onChange={(e) => setEditingItem({ ...editingItem, meaningJa: e.target.value })}
                        />
                      </label>
                      <label className="controls-field">
                        <span>強勢 / 声調数字</span>
                        <input
                          type="text"
                          value={editingItem.stress || ''}
                          onChange={(e) => setEditingItem({ ...editingItem, stress: e.target.value })}
                        />
                      </label>
                    </div>
                    <label className="controls-field">
                      <span>例文</span>
                      <input
                        type="text"
                        value={editingItem.example || ''}
                        onChange={(e) => setEditingItem({ ...editingItem, example: e.target.value })}
                      />
                    </label>
                    <div className="controls-grid">
                      <label className="controls-field">
                        <span>穴埋め文（____）</span>
                        <input
                          type="text"
                          value={editingItem.cloze || ''}
                          onChange={(e) => setEditingItem({ ...editingItem, cloze: e.target.value })}
                        />
                      </label>
                      <label className="controls-field">
                        <span>穴埋め正答（空欄時は見出し語に自動同期）</span>
                        <input
                          type="text"
                          value={editingItem.clozeAnswer || ''}
                          onChange={(e) => setEditingItem({ ...editingItem, clozeAnswer: e.target.value })}
                        />
                      </label>
                    </div>
                    <div className="row-between">
                      <button
                        className={`btn ${armedKey === `del_edit_${editingItem.id}` ? 'btn-danger' : ''}`}
                        style={{ color: 'var(--again)' }}
                        onClick={() =>
                          armOrRun(`del_edit_${editingItem.id}`, () => handleDeleteCustomItem(editingItem.id))
                        }
                      >
                        {armedKey === `del_edit_${editingItem.id}` ? '本当に削除？' : 'このカードを削除'}
                      </button>
                      <button className="btn btn-primary" onClick={handleSaveEditedItem}>
                        変更を保存
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ===================== VIEW 5: IMPORT ===================== */}
          {view === 'import' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="row-between">
                  <div>
                    <strong>{packMeta.label} 単語・フレーズの一括取り込み（JSONL / TSV）</strong>
                    <div style={{ fontSize: 12, color: 'var(--subtle)', marginTop: 2 }}>
                      収録資産:{' '}
                      {packMeta.tracks
                        .filter((t) => t.id !== 'weak')
                        .map((t) => `${t.shortLabel} (${allItems.filter((i) => i.track === t.id).length})`)
                        .join(' / ')}
                    </div>
                  </div>
                  <select value={importTrack} onChange={(e) => setImportTrack(e.target.value)}>
                    {importableTracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
                <textarea
                  rows={7}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  className="mono"
                  placeholder={
                    lang === 'zh'
                      ? '{"headword":"一举两得","ipa":"yī jǔ liǎng dé","stress":"1-3-3-2","meaningJa":"一石二鳥","cloze":"这样做能达到____的效果。","clozeAnswer":"一举两得"}'
                      : '{"headword":"prudent","ipa":"/ˈpruː.dənt/","stress":"PRU-dent","meaningJa":"慎重な、賢明な","cloze":"A ____ investor diversifies risk.","clozeAnswer":"prudent"}'
                  }
                />
                <div className="row-between">
                  <div className="row">
                    <button className="btn btn-primary" onClick={handleImport}>
                      取り込む
                    </button>
                    <button
                      className="btn"
                      onClick={() => {
                        const prompt =
                          lang === 'zh'
                            ? '中国語（普通話・HSK5-6または実務/ドラマ口語）の表現を JSONL 形式（1行1JSON）で20件作成してください。キー: headword(簡体字), ipa(声調符号付きピンイン), stress(数字声調 例: 1-3-3-2), connectedSpeech(変調・儿化メモ), meaningJa, nuanceEn, collocations(配列), paraphrase(配列), contrast(配列), example, cloze(____穴埋め文), clozeAnswer, clozeNote, register, tags(配列)。'
                            : 'TOEIC 900+ 帯の単語を JSONL 形式（1行1JSON）で20件作成してください。キー: headword, ipa(第1アクセントˈ付き), stress(強勢大文字 例: com-MEN-su-rate), meaningJa, nuanceEn, collocations(配列), paraphrase(配列), contrast(配列), example, cloze(____穴埋め文), clozeAnswer, clozeNote, register, tags(配列)。';
                        navigator.clipboard?.writeText(prompt);
                        notify('AI生成プロンプトをコピーしました');
                      }}
                    >
                      AI生成プロンプトをコピー
                    </button>
                  </div>
                  <div className="row">
                    <button className="btn" onClick={handleExportBackup}>
                      JSON書出
                    </button>
                    <button className="btn" onClick={() => restoreInputRef.current?.click()}>
                      JSON復元
                    </button>
                  </div>
                </div>
                {importMsg && (
                  <div className="mono" style={{ fontSize: 12, color: 'var(--good)' }}>
                    {importMsg}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ===================== VIEW 6: SETTINGS (v6.0 Personalization) ===================== */}
          {view === 'settings' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {/* 1-Tap Study Presets */}
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <div className="kicker">Presets</div>
                  <strong>1タップ学習プリセット</strong>
                </div>
                <div className="grid-2">
                  {STUDY_PRESETS.map((p) => {
                    const isActive = activePreset === p.id;
                    return (
                      <div key={p.id} className="subbox" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div className="row-between">
                          <strong>{p.label}</strong>
                          {isActive && <span className="badge badge-ok">適用中</span>}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{p.summary}</div>
                        <button
                          className={`btn ${isActive ? 'btn-primary' : ''}`}
                          onClick={() => handleApplyPreset(p.id)}
                        >
                          {isActive ? '適用中' : 'このプリセットを適用'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Audio & Voice Settings */}
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="row-between">
                  <div>
                    <div className="kicker">Audio &amp; Speech</div>
                    <strong>音声・自動再生ルール（モード別設定）</strong>
                  </div>
                  <button className="btn" onClick={refreshVoiceLists}>
                    端末ボイス再取得
                  </button>
                </div>

                <div>
                  <div className="controls-section-label">出題時に自動音声再生するモード</div>
                  <div className="row" style={{ gap: 12 }}>
                    {MODE_LABELS.map(([m, label]) => (
                      <label key={m} className="row" style={{ gap: 6, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={Boolean(settings.autoSpeakModes?.[m])}
                          onChange={(e) =>
                            setSettings((s) => ({
                              ...s,
                              autoSpeakModes: { ...s.autoSpeakModes, [m]: e.target.checked },
                            }))
                          }
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="row" style={{ gap: 14 }}>
                  <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={settings.autoSpeakOnReveal}
                      onChange={(e) => setSettings((s) => ({ ...s, autoSpeakOnReveal: e.target.checked }))}
                    />
                    <span>解答を開いた瞬間に自動再生</span>
                  </label>
                  <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={settings.echoHideJa}
                      onChange={(e) => setSettings((s) => ({ ...s, echoHideJa: e.target.checked }))}
                    />
                    <span>Echo/Shadow 解答を原語のみにする</span>
                  </label>
                </div>

                <div className="controls-grid">
                  <label className="controls-field">
                    <span>読み上げ速度</span>
                    <select
                      value={String(settings.speechRate)}
                      onChange={(e) => setSettings((s) => ({ ...s, speechRate: Number(e.target.value) }))}
                    >
                      <option value="0.8">0.8x（ゆっくり）</option>
                      <option value="1">1.0x（標準）</option>
                      <option value="1.2">1.2x（高速）</option>
                    </select>
                  </label>

                  <label className="controls-field">
                    <span>英語ボイス ({voicesEn.length})</span>
                    <select
                      value={settings.voiceNameEn}
                      onChange={(e) => setSettings((s) => ({ ...s, voiceNameEn: e.target.value }))}
                    >
                      <option value="">自動選択 (en-US優先)</option>
                      {voicesEn.map((v) => (
                        <option key={v.name} value={v.name}>
                          {v.name} ({v.lang} · {v.localService ? 'ローカル' : 'オンライン'})
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="controls-field">
                    <span>中国語ボイス ({voicesZh.length})</span>
                    <select
                      value={settings.voiceNameZh}
                      onChange={(e) => setSettings((s) => ({ ...s, voiceNameZh: e.target.value }))}
                    >
                      <option value="">自動選択 (zh-CN優先)</option>
                      {voicesZh.map((v) => (
                        <option key={v.name} value={v.name}>
                          {v.name} ({v.lang} · {v.localService ? 'ローカル' : 'オンライン'})
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="controls-field" style={{ justifyContent: 'flex-end' }}>
                    <span>ボイス試聴</span>
                    <button
                      className="btn"
                      onClick={() =>
                        speakText(
                          lang === 'zh'
                            ? '你好，欢迎使用中文语音测试。'
                            : 'Hello, this is a voice clarity check.',
                          settings.speechRate,
                          lang,
                          activeVoice
                        )
                      }
                    >
                      現在の言語で試聴
                    </button>
                  </div>
                </div>
                {(missingVoiceEn || missingVoiceZh) && (
                  <div className="mono" style={{ fontSize: 11, color: 'var(--hard)' }}>
                    ※ 選択済みのボイスがこの端末で見つからないため、自動選択へフォールバックします。
                  </div>
                )}
              </div>

              {/* SRS, Latency & Display Settings (Full Parity with Quick Accordion) */}
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <div className="kicker">SRS &amp; Cognitive Load</div>
                  <strong>記憶定着・出題・操作チューニング</strong>
                </div>
                <div className="controls-grid">
                  <label className="controls-field">
                    <span>1日の新規カード上限（本日 {introducedToday}語）</span>
                    <select
                      value={String(settings.dailyNewLimit)}
                      onChange={(e) => setSettings((s) => ({ ...s, dailyNewLimit: Number(e.target.value) }))}
                    >
                      <option value="5">5語（復習最優先）</option>
                      <option value="10">10語</option>
                      <option value="15">15語（推奨）</option>
                      <option value="20">20語</option>
                      <option value="30">30語</option>
                      <option value="999">無制限</option>
                    </select>
                  </label>
                  <label className="controls-field">
                    <span>1セッションの出題数</span>
                    <select
                      value={String(settings.sessionSize)}
                      onChange={(e) => setSettings((s) => ({ ...s, sessionSize: Number(e.target.value) }))}
                    >
                      {[10, 20, 30, 50].map((n) => (
                        <option key={n} value={n}>
                          {n}問
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="controls-field">
                    <span>遅延Weakしきい値</span>
                    <select
                      value={String(settings.slowThresholdMs)}
                      onChange={(e) => setSettings((s) => ({ ...s, slowThresholdMs: Number(e.target.value) }))}
                    >
                      <option value="3000">3.0秒（厳格）</option>
                      <option value="4000">4.0秒（推奨）</option>
                      <option value="5000">5.0秒</option>
                      <option value="6000">6.0秒</option>
                    </select>
                  </label>
                  <label className="controls-field">
                    <span>評価ボタン数</span>
                    <select
                      value={settings.scale}
                      onChange={(e) => setSettings((s) => ({ ...s, scale: e.target.value as '2' | '4' }))}
                    >
                      <option value="4">4択 (Again/Hard/Good/Easy)</option>
                      <option value="2">2択 (Again/Good)</option>
                    </select>
                  </label>
                  <label className="controls-field">
                    <span>判定方式 (Vocab/Cloze)</span>
                    <select
                      value={settings.judgeMode}
                      onChange={(e) => setSettings((s) => ({ ...s, judgeMode: e.target.value as 'self' | 'type' }))}
                    >
                      <option value="self">自己判定</option>
                      <option value="type">入力確認</option>
                    </select>
                  </label>
                  <label className="controls-field">
                    <span>出題方向 (Vocab)</span>
                    <select
                      value={normalizedDirection}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, direction: e.target.value as 'target-ja' | 'ja-target' }))
                      }
                    >
                      <option value="target-ja">{packMeta.targetToJaLabel}</option>
                      <option value="ja-target">{packMeta.jaToTargetLabel}</option>
                    </select>
                  </label>
                  <label className="controls-field">
                    <span>RSVP 速読スピード</span>
                    <select
                      value={String(settings.rsvpWpm)}
                      onChange={(e) => setSettings((s) => ({ ...s, rsvpWpm: Number(e.target.value) }))}
                    >
                      {[180, 240, 280, 340, 420, 500].map((w) => (
                        <option key={w} value={w}>
                          {w} WPM
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="row" style={{ gap: 14 }}>
                  <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={settings.showLatencyFeedback}
                      onChange={(e) => setSettings((s) => ({ ...s, showLatencyFeedback: e.target.checked }))}
                    />
                    <span>解答時に想起スピード評価（2秒反射）を表示</span>
                  </label>
                  <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={settings.shadowShowScript}
                      onChange={(e) => setSettings((s) => ({ ...s, shadowShowScript: e.target.checked }))}
                    />
                    <span>Shadow 初期表示を Scripted（文字あり）にする</span>
                  </label>
                  <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={settings.swipeEnabled}
                      onChange={(e) => setSettings((s) => ({ ...s, swipeEnabled: e.target.checked }))}
                    />
                    <span>スワイプ判定（←Again / Good→）</span>
                  </label>
                </div>
              </div>

              {/* Data Management (with 2-tap safety) */}
              <div className="card row-between" style={{ fontSize: 12 }}>
                <div>
                  <strong>データ管理（IndexedDB ローカル保存）</strong>
                  <div style={{ color: 'var(--subtle)', marginTop: 2 }}>
                    進捗・カスタムカード・保存記事をすべてJSONで書き出し/復元できます
                  </div>
                </div>
                <div className="row">
                  <button className="btn" onClick={handleExportBackup}>
                    JSON書出
                  </button>
                  <button className="btn" onClick={() => restoreInputRef.current?.click()}>
                    JSON復元
                  </button>
                  <button
                    className={`btn ${armedKey === `reset_${lang}` ? 'btn-danger' : ''}`}
                    style={{ color: 'var(--again)' }}
                    onClick={() =>
                      armOrRun(`reset_${lang}`, () => {
                        setProgress((prev) => {
                          const next: Record<string, ProgressRecord> = {};
                          for (const [k, v] of Object.entries(prev)) {
                            if (!k.startsWith(`${lang}:`)) next[k] = v;
                          }
                          return next;
                        });
                        notify(`${packMeta.label} の学習進捗をリセットしました`);
                      })
                    }
                  >
                    {armedKey === `reset_${lang}`
                      ? `もう一度押して${packMeta.shortLabel}進捗を消去`
                      : `${packMeta.shortLabel}進捗リセット`}
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
