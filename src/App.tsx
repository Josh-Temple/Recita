import React, { useEffect, useMemo, useRef, useState } from 'react';
import { computeLanguageAnalytics, FAST_RESPONSE_THRESHOLD_MS } from './domain/analytics';
import { speakText, stopSpeech } from './domain/audio';
import { buildBackupJson, parseBackupJson } from './domain/backup';
import {
  analyzeImmersionText,
  buildImmersionCard,
  buildImmersionDeckFromSentences,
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
import { chunkSentence } from './domain/rsvp';
import {
  buildSessionQueue,
  computeNextProgress,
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
  SessionCard,
  TrackId,
} from './domain/types';

type AppView = 'drill' | 'immerse' | 'stats' | 'library' | 'import';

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

export default function App() {
  const bootSettings = useMemo(loadBootSettingsSync, []);
  const [hydrated, setHydrated] = useState(false);
  const [packLoading, setPackLoading] = useState(true);
  const [builtinItems, setBuiltinItems] = useState<LexisItem[]>([]);

  const [view, setView] = useState<AppView>('drill');
  const [progress, setProgress] = useState<Record<string, ProgressRecord>>({});
  const [customItems, setCustomItems] = useState<LexisItem[]>([]);
  const [settings, setSettings] = useState<AppSettings>(bootSettings);
  const [track, setTrack] = useState<TrackId>(LANGUAGE_PACKS[bootSettings.language].defaultTrack);
  const [controlsOpen, setControlsOpen] = useState(false);

  const [queue, setQueue] = useState<SessionCard[]>([]);
  const [qIndex, setQIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [hintLevel, setHintLevel] = useState(0);
  const [typed, setTyped] = useState('');
  const [typeMatch, setTypeMatch] = useState('');
  const [sessionTimes, setSessionTimes] = useState<number[]>([]);
  const [sessionWeak, setSessionWeak] = useState<string[]>([]);
  const [toast, setToast] = useState('');

  // RSVP state
  const [rsvpIdx, setRsvpIdx] = useState(0);
  const [rsvpPlaying, setRsvpPlaying] = useState(false);

  // Pattern state
  const [patternSelected, setPatternSelected] = useState<PatternTile[]>([]);

  // Shadow (voice recording self-check) state with iOS Safari safeguards
  const [isRecording, setIsRecording] = useState(false);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [micNote, setMicNote] = useState('');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recGenRef = useRef(0);
  const playbackRef = useRef<HTMLAudioElement | null>(null);

  // Immersion Reader (Phase 4) state
  const [immRawText, setImmRawText] = useState('');
  const [immSubmitted, setImmSubmitted] = useState('');
  const [selectedImm, setSelectedImm] = useState<{
    sentenceIndex: number;
    tokenIndex: number;
    token: ImmersionToken;
    sentenceText: string;
  } | null>(null);
  const [immMeaningInput, setImmMeaningInput] = useState('');

  // Library / Import state
  const [search, setSearch] = useState('');
  const [libFilter, setLibFilter] = useState<'all' | 'due' | 'weak' | 'slow' | 'unseen'>('all');
  const [importText, setImportText] = useState('');
  const [importTrack, setImportTrack] = useState<string>(LANGUAGE_PACKS[bootSettings.language].defaultTrack);
  const [importMsg, setImportMsg] = useState('');

  const shownAtRef = useRef<number>(Date.now());
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const lang: LanguageId = settings.language;
  const packMeta = LANGUAGE_PACKS[lang];
  const normalizedDirection = normalizeDirection(settings.direction);

  function notify(msg: string) {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast('');
      toastTimerRef.current = null;
    }, 2400);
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
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Hydrate from IndexedDB (migrating v3 localStorage automatically)
  useEffect(() => {
    let active = true;
    loadPersistedState().then(({ state, migratedFromV3 }) => {
      if (!active) return;
      setProgress(state.progress);
      setCustomItems(state.customItems);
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
    void savePersistedState(progress, customItems, settings);
  }, [hydrated, progress, customItems, settings]);

  // Stop speech when leaving drill view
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
  const allItems = useMemo(() => [...builtinItems, ...langCustomItems], [builtinItems, langCustomItems]);
  const itemMap = useMemo(() => new Map(allItems.map((i) => [i.id, i])), [allItems]);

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

  function startSession(targetTrack = track, mode = settings.learningMode, forcedIds?: string[]) {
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
    const nextQueue = buildSessionQueue(pool, progress, settings.sessionSize, Date.now(), lang);
    setQueue(nextQueue);
    setQIndex(0);
    setRevealed(false);
    setHintLevel(0);
    setTyped('');
    setTypeMatch('');
    setPatternSelected([]);
    setSessionTimes([]);
    setSessionWeak([]);
    setRsvpIdx(0);
    setRsvpPlaying(mode === 'rsvp');
    shownAtRef.current = Date.now();
  }

  useEffect(() => {
    if (packLoading || !hydrated) return;
    startSession(track, settings.learningMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packLoading, hydrated, lang, track, settings.learningMode, settings.sessionSize]);

  function handleSwitchLanguage(nextLang: LanguageId) {
    if (nextLang === lang) return;
    cleanupRecording();
    stopSpeech();
    const nextPack = LANGUAGE_PACKS[nextLang];
    setSettings((s) => ({ ...s, language: nextLang }));
    setTrack(nextPack.defaultTrack);
    setImportTrack(nextPack.defaultTrack);
    setSearch('');
    setSelectedImm(null);
    setImmSubmitted('');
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

  // Auto-play audio in Echo & Shadow modes (configurable in Settings)
  useEffect(() => {
    if (
      view === 'drill' &&
      settings.autoSpeakOnPrompt &&
      (settings.learningMode === 'echo' || settings.learningMode === 'shadow') &&
      currentItem &&
      !revealed
    ) {
      speakText(currentItem.example || currentItem.headword, settings.speechRate, lang);
    }
  }, [qIndex, view, settings.autoSpeakOnPrompt, settings.learningMode, currentItem?.id, revealed, settings.speechRate, lang]);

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
    setRevealed(true);
    setRsvpPlaying(false);
    if (settings.autoSpeakOnReveal && settings.learningMode !== 'echo' && settings.learningMode !== 'shadow') {
      speakText(currentItem.headword, settings.speechRate, lang);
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
    const elapsed = Math.min(30000, Math.max(200, Date.now() - shownAtRef.current));
    setSessionTimes((prev) => [...prev, elapsed]);

    const key = makeProgressKey(lang, currentItem.id);
    const { record, reinsertOffset } = computeNextProgress(
      getRec(currentItem.id),
      rating,
      elapsed,
      settings.slowThresholdMs
    );
    setProgress((prev) => ({ ...prev, [key]: record }));

    if (rating === 'again' || rating === 'hard' || elapsed >= settings.slowThresholdMs) {
      setSessionWeak((prev) => (prev.includes(currentItem.id) ? prev : [...prev, currentItem.id]));
    }
    if (reinsertOffset !== null) {
      setQueue((prev) => reinsertCard(prev, qIndex, currentItem.id, reinsertOffset));
    }

    setQIndex((prev) => prev + 1);
    setRevealed(false);
    setHintLevel(0);
    setTyped('');
    setTypeMatch('');
    setPatternSelected([]);
    setRsvpIdx(0);
    setRsvpPlaying(settings.learningMode === 'rsvp');
    shownAtRef.current = Date.now();
  }

  // Touch swipe handlers (left = Again, right = Good when revealed), ignoring interactive controls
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

  // Keyboard shortcuts (with modifier & IME guards)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (view !== 'drill') return;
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
        speakText(text, settings.speechRate, lang);
      } else if (revealed) {
        if (e.key === '1') handleRate('again');
        else if (e.key === '2') handleRate(settings.scale === '2' ? 'again' : 'hard');
        else if (e.key === '3') handleRate('good');
        else if (e.key === '4') handleRate(settings.scale === '2' ? 'good' : 'easy');
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Phase 4: Immersion analysis (memoized over submitted text + corpus + progress)
  const immersionAnalysis = useMemo(() => {
    if (!immSubmitted.trim()) return null;
    return analyzeImmersionText(immSubmitted, lang, allItems, progress, settings.slowThresholdMs);
  }, [immSubmitted, lang, allItems, progress, settings.slowThresholdMs]);

  // Phase 5: Mastery Analytics (memoized per language)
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
    let items = getTrackItems(track);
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
  }, [track, libFilter, search, progress, allItems, settings.slowThresholdMs, lang]);

  function handleExportBackup() {
    const json = buildBackupJson(progress, customItems, settings);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lexis-v5-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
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
      setProgress(parsed.progress);
      setCustomItems(parsed.customItems);
      if (parsed.settings) {
        const restoredLang: LanguageId =
          parsed.settings.language === 'zh' || parsed.settings.language === 'en'
            ? parsed.settings.language
            : settings.language;
        setSettings((prev) => ({
          ...prev,
          ...parsed.settings,
          language: restoredLang,
          direction: normalizeDirection(parsed.settings?.direction ?? prev.direction),
        }));
        const nextPack = LANGUAGE_PACKS[restoredLang];
        setTrack(nextPack.defaultTrack);
        setImportTrack(nextPack.defaultTrack);
      }
      notify(`復元完了（進捗 ${Object.keys(parsed.progress).length}件 / 追加 ${parsed.customItems.length}件）`);
    };
    reader.readAsText(file);
    e.target.value = '';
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

  function handleAddImmersionWord() {
    if (!selectedImm) return;
    const targetTrack = packMeta.defaultTrack;
    const card = buildImmersionCard(
      selectedImm.token.text,
      selectedImm.sentenceText,
      lang,
      targetTrack,
      immMeaningInput || selectedImm.token.item?.meaningJa || ''
    );
    setCustomItems((prev) => [...prev, card]);
    setImmMeaningInput('');
    setSelectedImm(null);
    notify(`「${card.headword}」を穴埋めSRSカードとして追加しました`);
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

  const controlsSummary = [
    `${settings.scale}択`,
    `${settings.sessionSize}問`,
    settings.learningMode === 'rsvp' ? `${settings.rsvpWpm}WPM` : `${settings.speechRate}x`,
    settings.swipeEnabled ? 'スワイプON' : 'スワイプOFF',
  ].join(' · ');

  const masteryPct = analytics.totalItems
    ? Math.round((analytics.masteryBands.mastered / analytics.totalItems) * 100)
    : 0;
  const velocityTotal =
    analytics.velocity.fastCount + analytics.velocity.mediumCount + analytics.velocity.slowCount;
  const maxDayCount = Math.max(1, ...analytics.recent7Days.map((d) => d.reviewedCount));

  return (
    <div className="wrap">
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
          <span className="badge mono">v5.1</span>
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

      {packLoading ? (
        <div className="card" style={{ textAlign: 'center', padding: 32, color: 'var(--subtle)' }}>
          {packMeta.label} パックを読み込み中...
        </div>
      ) : (
        <>
          {/* ===================== VIEW 1: DRILL ===================== */}
          {view === 'drill' && (
            <>
              {/* Horizontal Mode Rail */}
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

              {/* Horizontal Track Rail */}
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

              {/* Fragmenta-style Collapsible Settings Accordion */}
              <button
                type="button"
                className="controls-toggle"
                aria-expanded={controlsOpen}
                onClick={() => setControlsOpen((o) => !o)}
              >
                <span>学習設定</span>
                <span className="controls-summary">
                  <span>{controlsSummary}</span>
                  <span className="controls-plus" aria-hidden="true">
                    {controlsOpen ? '−' : '+'}
                  </span>
                </span>
              </button>

              {controlsOpen && (
                <div className="controls-panel">
                  <div>
                    <div className="controls-section-label">Drill / 出題・判定</div>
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
                          <option value="4">4択 (Again/Hard/Good/Easy)</option>
                          <option value="2">2択 (Again/Good)</option>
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
                      <label className="controls-field">
                        <span>遅延Weak基準</span>
                        <select
                          value={String(settings.slowThresholdMs)}
                          onChange={(e) =>
                            setSettings((s) => ({ ...s, slowThresholdMs: Number(e.target.value) }))
                          }
                        >
                          <option value="3000">3.0秒</option>
                          <option value="4000">4.0秒（推奨）</option>
                          <option value="5000">5.0秒</option>
                          <option value="6000">6.0秒</option>
                        </select>
                      </label>
                    </div>
                  </div>

                  <div>
                    <div className="controls-section-label">Audio &amp; Controls / 音声・操作</div>
                    <div className="row-between" style={{ gap: 10 }}>
                      <div className="row" style={{ gap: 12 }}>
                        <label className="row" style={{ gap: 6 }}>
                          <span style={{ fontSize: 11, color: 'var(--subtle)' }}>速度</span>
                          <select
                            aria-label="Speech speed"
                            value={String(settings.speechRate)}
                            onChange={(e) =>
                              setSettings((s) => ({ ...s, speechRate: Number(e.target.value) }))
                            }
                            style={{ minHeight: 32, padding: '4px 8px' }}
                          >
                            <option value="0.8">0.8x</option>
                            <option value="1">1.0x</option>
                            <option value="1.2">1.2x</option>
                          </select>
                        </label>
                        <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={settings.autoSpeakOnPrompt}
                            onChange={(e) =>
                              setSettings((s) => ({ ...s, autoSpeakOnPrompt: e.target.checked }))
                            }
                          />
                          <span>出題時自動音声 (Echo/Shadow)</span>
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
                        {(settings.learningMode === 'echo' || settings.learningMode === 'shadow') && (
                          <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={settings.echoHideJa}
                              onChange={(e) => setSettings((s) => ({ ...s, echoHideJa: e.target.checked }))}
                            />
                            <span>原語のみ</span>
                          </label>
                        )}
                        <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={settings.swipeEnabled}
                            onChange={(e) => setSettings((s) => ({ ...s, swipeEnabled: e.target.checked }))}
                          />
                          <span>スワイプ判定</span>
                        </label>
                      </div>
                      <button className="btn" onClick={() => startSession()}>
                        セッション再開
                      </button>
                    </div>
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
                <div className="card" style={{ textAlign: 'center', padding: 32 }}>
                  <div style={{ fontSize: 14, color: 'var(--muted)' }}>
                    このモード × トラックに該当カードがありません。別のトラックまたはモードを選んでください。
                  </div>
                </div>
              ) : qIndex >= queue.length ? (
                <div className="card" style={{ textAlign: 'center', padding: 28 }}>
                  <h2 style={{ margin: '0 0 12px', fontSize: 18 }}>セッション完了</h2>
                  <div className="row" style={{ justifyContent: 'center', gap: 10, marginBottom: 16 }}>
                    <div className="subbox mono">Reviewed: {sessionTimes.length}</div>
                    <div className="subbox mono">Avg: {avgSec}s/card</div>
                    <div className="subbox mono">Weak/Slow: {sessionWeak.length}</div>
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
                                lang
                              )
                            }
                          >
                            音声 [A]
                          </button>
                        </div>
                      </div>

                      {/* MODE 1: VOCAB (Hides IPA/Pinyin & Stress/Tones until reveal) */}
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
                        <div style={{ padding: '16px 0' }}>
                          <button
                            className="btn btn-primary"
                            style={{ padding: '12px 18px', fontSize: 14 }}
                            onClick={() =>
                              speakText(currentItem.example || currentItem.headword, settings.speechRate, lang)
                            }
                          >
                            もう一度聴く ({settings.speechRate}x) [A]
                          </button>
                          <p style={{ fontSize: 13, color: 'var(--subtle)', marginTop: 10 }}>
                            音だけを聴いて頭の中（または口頭）で再構成してから解答を開いてください。
                          </p>
                        </div>
                      )}

                      {/* MODE 5: SHADOW */}
                      {settings.learningMode === 'shadow' && (
                        <div style={{ padding: '14px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <div className="row">
                            <button
                              className="btn btn-primary"
                              style={{ padding: '11px 16px', fontSize: 13 }}
                              onClick={() =>
                                speakText(currentItem.example || currentItem.headword, settings.speechRate, lang)
                              }
                            >
                              モデル音声 ({settings.speechRate}x) [A]
                            </button>
                            <button
                              className={`btn ${isRecording ? 'btn-danger' : ''}`}
                              style={{ padding: '11px 16px', fontSize: 13 }}
                              onClick={() => void toggleShadowRecord()}
                            >
                              {isRecording ? '■ 録音停止 [R]' : '● 録音して比較 [R]'}
                            </button>
                            {recordedUrl && (
                              <button
                                className="btn"
                                style={{ padding: '11px 14px', fontSize: 13 }}
                                onClick={playRecordedAudio}
                              >
                                ▶ 自分の音声を再生
                              </button>
                            )}
                          </div>
                          <p style={{ fontSize: 13, color: 'var(--subtle)', margin: 0 }}>
                            モデル音声に重ねて発話し、自分の録音と聞き比べて声調・強勢・音声変化を確認してください。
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
                              <span
                                className="mono"
                                style={{ fontSize: 10, textTransform: 'uppercase', color: 'var(--subtle)' }}
                              >
                                Answer · {packMeta.phoneticsLabel}
                              </span>
                              {settings.swipeEnabled && (
                                <span className="mono" style={{ fontSize: 10, color: 'var(--subtle)' }}>
                                  ← Again / Good →
                                </span>
                              )}
                            </div>
                            <div className="row" style={{ alignItems: 'baseline', gap: 10, marginTop: 3 }}>
                              <span style={{ fontSize: 20, fontWeight: 700 }}>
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

          {/* ===================== VIEW 2: IMMERSE (PHASE 4) ===================== */}
          {view === 'immerse' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="row-between">
                  <div>
                    <strong>Immersion Reader（記事・SRT/VTT字幕マイニング）</strong>
                    <div style={{ fontSize: 12, color: 'var(--subtle)', marginTop: 2 }}>
                      ニュース記事・メモ・SRT/VTT字幕を貼り付けると既知/弱点/未知語を自動ハイライトし、1タップでSRS教材化します。
                    </div>
                  </div>
                  <button
                    className="btn"
                    onClick={() => {
                      const sample = SAMPLE_IMMERSION[lang];
                      setImmRawText(sample);
                      setImmSubmitted(sample);
                      setSelectedImm(null);
                    }}
                  >
                    サンプル読込
                  </button>
                </div>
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
                    {immSubmitted && (
                      <button
                        className="btn"
                        onClick={() => {
                          setImmRawText('');
                          setImmSubmitted('');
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

              {immersionAnalysis && immersionAnalysis.sentences.length > 0 && (
                <>
                  {/* Coverage Summary */}
                  <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div className="row-between">
                      <strong style={{ fontSize: 13 }}>語彙カバレッジ（{packMeta.shortLabel}）</strong>
                      <span className="mono" style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 700 }}>
                        {immersionAnalysis.stats.coveragePct}% ({immersionAnalysis.stats.totalTokens} tokens)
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
                      <span style={{ color: 'var(--again)' }}>弱点: {immersionAnalysis.stats.weakCount}</span>
                      <span style={{ color: 'var(--accent)' }}>未知/未学習: {immersionAnalysis.stats.unseenCount}</span>
                    </div>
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

              {/* Bottom Token Drawer */}
              {selectedImm && (
                <div className="imm-drawer" role="dialog" aria-label="Token inspector">
                  <div className="imm-drawer-inner">
                    <div className="row-between">
                      <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                        <strong style={{ fontSize: 18 }}>{selectedImm.token.text}</strong>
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
                        onClick={() => speakText(selectedImm.sentenceText, settings.speechRate, lang)}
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
              {/* KPI Grid */}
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

              {/* Mastery Bands */}
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="row-between">
                  <strong style={{ fontSize: 13 }}>定着ステージ分布（{packMeta.label}）</strong>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
                    学習済 {analytics.seenCount} / {analytics.totalItems}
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
                  <span style={{ color: 'var(--accent)' }}>
                    強化中(step 2-3): {analytics.masteryBands.consolidating}
                  </span>
                  <span style={{ color: 'var(--hard)' }}>初期(step 0-1): {analytics.masteryBands.learning}</span>
                  <span>未学習: {analytics.masteryBands.unseen}</span>
                </div>
              </div>

              {/* Reaction Velocity + Weak Breakdown */}
              <div className="grid-2">
                <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <strong style={{ fontSize: 13 }}>想起スピード分布</strong>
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

              {/* Recent 7 Days Review Activity (Pure CSS Bar Chart) */}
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

              {/* Track Breakdown */}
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
                    className={`chip ${track === t.id ? 'active' : ''}`}
                    onClick={() => setTrack(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </section>
              <div className="row">
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="単語・ピンイン/発音・意味・タグで検索..."
                  style={{ flex: 1, minWidth: 180, padding: '8px 10px' }}
                />
                <select value={libFilter} onChange={(e) => setLibFilter(e.target.value as typeof libFilter)}>
                  <option value="all">すべて</option>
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
                {packMeta.label} · {libraryItems.length} items
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {libraryItems.slice(0, 120).map((it) => {
                  const p = getRec(it.id);
                  const reason = getWeakReason(p, settings.slowThresholdMs);
                  return (
                    <div key={it.id} className="card" style={{ padding: 12 }}>
                      <div className="row-between">
                        <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                          <strong>{it.headword}</strong>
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
                    </div>
                  );
                })}
              </div>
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

              <div className="card row-between" style={{ fontSize: 12 }}>
                <div>
                  <strong>遅延Weak判定しきい値 & ストレージ</strong>
                  <div style={{ color: 'var(--subtle)', marginTop: 2 }}>
                    平均回答時間がこの秒数以上の語を自動で Weak へ抽出（IndexedDB保存・言語別名前空間）
                  </div>
                </div>
                <div className="row">
                  <select
                    value={String(settings.slowThresholdMs)}
                    onChange={(e) => setSettings((s) => ({ ...s, slowThresholdMs: Number(e.target.value) }))}
                  >
                    <option value="3000">3.0秒</option>
                    <option value="4000">4.0秒（推奨）</option>
                    <option value="5000">5.0秒</option>
                    <option value="6000">6.0秒</option>
                  </select>
                  <button
                    className="btn"
                    style={{ color: 'var(--again)' }}
                    onClick={() => {
                      setProgress((prev) => {
                        const next: Record<string, ProgressRecord> = {};
                        for (const [k, v] of Object.entries(prev)) {
                          if (!k.startsWith(`${lang}:`)) next[k] = v;
                        }
                        return next;
                      });
                      notify(`${packMeta.label} の学習進捗をリセットしました`);
                    }}
                  >
                    {packMeta.shortLabel}進捗リセット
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
