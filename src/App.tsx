import React, { useEffect, useMemo, useRef, useState } from 'react';
import { speakText } from './domain/audio';
import { buildBackupJson, parseBackupJson } from './domain/backup';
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

export default function App() {
  const bootSettings = useMemo(loadBootSettingsSync, []);
  const [hydrated, setHydrated] = useState(false);
  const [packLoading, setPackLoading] = useState(true);
  const [builtinItems, setBuiltinItems] = useState<LexisItem[]>([]);

  const [view, setView] = useState<'drill' | 'library' | 'import'>('drill');
  const [progress, setProgress] = useState<Record<string, ProgressRecord>>({});
  const [customItems, setCustomItems] = useState<LexisItem[]>([]);
  const [settings, setSettings] = useState<AppSettings>(bootSettings);
  const [track, setTrack] = useState<TrackId>(LANGUAGE_PACKS[bootSettings.language].defaultTrack);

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

  // Pattern (word-order / chunk assembly) state
  const [patternSelected, setPatternSelected] = useState<PatternTile[]>([]);

  // Shadow (voice recording self-check) state
  const [isRecording, setIsRecording] = useState(false);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [micNote, setMicNote] = useState('');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);

  // Library / Import state
  const [search, setSearch] = useState('');
  const [libFilter, setLibFilter] = useState<'all' | 'due' | 'weak' | 'slow' | 'unseen'>('all');
  const [importText, setImportText] = useState('');
  const [importTrack, setImportTrack] = useState<string>(LANGUAGE_PACKS[bootSettings.language].defaultTrack);
  const [importMsg, setImportMsg] = useState('');

  const shownAtRef = useRef<number>(Date.now());
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const lang: LanguageId = settings.language;
  const packMeta = LANGUAGE_PACKS[lang];
  const normalizedDirection = normalizeDirection(settings.direction);

  function notify(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast(''), 2400);
  }

  function cleanupRecording() {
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

  useEffect(() => () => cleanupRecording(), []);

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
    if (!allItems.length) {
      setQueue([]);
      return;
    }
    let pool: LexisItem[];
    if (forcedIds && forcedIds.length) {
      const set = new Set(forcedIds);
      pool = allItems.filter((i) => set.has(i.id));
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
    const nextPack = LANGUAGE_PACKS[nextLang];
    setSettings((s) => ({ ...s, language: nextLang }));
    setTrack(nextPack.defaultTrack);
    setImportTrack(nextPack.defaultTrack);
    setSearch('');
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

  // Auto-play audio in Echo & Shadow modes
  useEffect(() => {
    if (
      view === 'drill' &&
      (settings.learningMode === 'echo' || settings.learningMode === 'shadow') &&
      currentItem &&
      !revealed
    ) {
      speakText(currentItem.example || currentItem.headword, settings.speechRate, lang);
    }
  }, [qIndex, view, settings.learningMode, currentItem?.id, revealed, settings.speechRate, lang]);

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
      recorderRef.current.stop();
      setIsRecording(false);
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setMicNote('このブラウザは録音非対応です（口頭シャドーイングでそのまま自己判定できます）');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      recChunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) recChunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(recChunksRef.current, { type: rec.mimeType || 'audio/webm' });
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
    const audio = new Audio(recordedUrl);
    void audio.play();
  }

  function handleReveal() {
    if (revealed || !currentItem) return;
    if (isRecording && recorderRef.current) {
      recorderRef.current.stop();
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

  // Touch swipe handlers (left = Again, right = Good when revealed)
  function onTouchStart(e: React.TouchEvent) {
    if (!settings.swipeEnabled || !revealed) return;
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

  // Keyboard shortcuts
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (view !== 'drill') return;
      const tag = (document.activeElement?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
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

  const dueCount = useMemo(
    () => allItems.filter((i) => isDue(getProgressForItem(progress, lang, i.id))).length,
    [allItems, progress, lang]
  );
  const weakCount = useMemo(
    () =>
      allItems.filter((i) => getWeakReason(getProgressForItem(progress, lang, i.id), settings.slowThresholdMs) !== null)
        .length,
    [allItems, progress, lang, settings.slowThresholdMs]
  );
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
      items = items.filter((i) => getWeakReason(getProgressForItem(progress, lang, i.id), settings.slowThresholdMs) !== null);
    if (libFilter === 'slow')
      items = items.filter((i) => (getProgressForItem(progress, lang, i.id)?.avgResponseMs || 0) >= settings.slowThresholdMs);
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
    a.download = `lexis-v4-backup-${new Date().toISOString().slice(0, 10)}.json`;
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
        setSettings((prev) => ({
          ...prev,
          ...parsed.settings,
          language: parsed.settings?.language === 'zh' ? 'zh' : prev.language,
          direction: normalizeDirection(parsed.settings?.direction ?? prev.direction),
        }));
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

  function switchMode(mode: LearningMode) {
    cleanupRecording();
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
  const patternExact = Boolean(patternPuzzle && patternComplete && isPatternExactMatch(patternSelected, patternPuzzle.chunks));

  return (
    <div className="wrap">
      <input
        ref={restoreInputRef}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        onChange={handleRestoreFile}
      />

      <header className="header">
        <div className="brand">
          <span>LEXIS</span>
          <span className="badge mono">v4.2</span>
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
        <nav className="nav">
          {(['drill', 'library', 'import'] as const).map((v) => (
            <button key={v} className={`btn btn-ghost ${view === v ? 'active' : ''}`} onClick={() => setView(v)}>
              {v[0].toUpperCase() + v.slice(1)}
            </button>
          ))}
          <button className="btn" onClick={() => setSettings((s) => ({ ...s, dark: !s.dark }))}>
            {settings.dark ? 'Light' : 'Dark'}
          </button>
        </nav>
      </header>

      {/* Mode Switcher + Stats */}
      <section className="row-between" style={{ padding: '10px 0 6px' }}>
        <div className="row">
          {(
            [
              ['vocab', 'Vocab 単語'],
              ['cloze', 'Cloze 穴埋め'],
              ['pattern', 'Pattern 語順'],
              ['echo', 'Echo 聴解'],
              ['shadow', 'Shadow 発話'],
              ['rsvp', 'RSVP 速読'],
            ] as [LearningMode, string][]
          ).map(([m, label]) => (
            <button
              key={m}
              className={`chip ${settings.learningMode === m ? 'active' : ''}`}
              onClick={() => switchMode(m)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="row mono" style={{ fontSize: 12, color: 'var(--subtle)' }}>
          <span>Due {dueCount}</span>
          <span>Weak {weakCount}</span>
          <span>{avgSec}s</span>
        </div>
      </section>

      {/* Track Bar */}
      <section className="row" style={{ paddingBottom: 8, overflowX: 'auto' }}>
        {trackButtons.map((t) => (
          <button key={t.id} className={`chip ${track === t.id ? 'active' : ''}`} onClick={() => setTrack(t.id)}>
            {t.label}
          </button>
        ))}
      </section>

      {packLoading ? (
        <div className="card" style={{ textAlign: 'center', padding: 32, color: 'var(--subtle)' }}>
          {packMeta.label} パックを読み込み中...
        </div>
      ) : (
        <>
          {view === 'drill' && (
            <>
              <div className="controls-bar row-between">
                <div className="row">
                  {(settings.learningMode === 'vocab' || settings.learningMode === 'cloze') && (
                    <select
                      aria-label="Judge mode"
                      value={settings.judgeMode}
                      onChange={(e) => setSettings((s) => ({ ...s, judgeMode: e.target.value as 'self' | 'type' }))}
                    >
                      <option value="self">自己判定</option>
                      <option value="type">入力確認</option>
                    </select>
                  )}
                  <select
                    aria-label="Rating scale"
                    value={settings.scale}
                    onChange={(e) => setSettings((s) => ({ ...s, scale: e.target.value as '2' | '4' }))}
                  >
                    <option value="4">4択</option>
                    <option value="2">2択</option>
                  </select>
                  {settings.learningMode === 'vocab' && (
                    <select
                      aria-label="Direction"
                      value={normalizedDirection}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, direction: e.target.value as 'target-ja' | 'ja-target' }))
                      }
                    >
                      <option value="target-ja">{packMeta.targetToJaLabel}</option>
                      <option value="ja-target">{packMeta.jaToTargetLabel}</option>
                    </select>
                  )}
                  {settings.learningMode === 'rsvp' && (
                    <select
                      aria-label="RSVP WPM"
                      value={String(settings.rsvpWpm)}
                      onChange={(e) => setSettings((s) => ({ ...s, rsvpWpm: Number(e.target.value) }))}
                    >
                      {[180, 240, 280, 340, 420, 500].map((w) => (
                        <option key={w} value={w}>
                          {w} WPM
                        </option>
                      ))}
                    </select>
                  )}
                  {(settings.learningMode === 'echo' || settings.learningMode === 'shadow') && (
                    <>
                      <select
                        aria-label="Speech speed"
                        value={String(settings.speechRate)}
                        onChange={(e) => setSettings((s) => ({ ...s, speechRate: Number(e.target.value) }))}
                      >
                        <option value="0.8">0.8x</option>
                        <option value="1">1.0x</option>
                        <option value="1.2">1.2x</option>
                      </select>
                      <label className="row" style={{ gap: 4, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={settings.echoHideJa}
                          onChange={(e) => setSettings((s) => ({ ...s, echoHideJa: e.target.checked }))}
                        />
                        <span>原語のみ</span>
                      </label>
                    </>
                  )}
                  <label className="row" style={{ gap: 4, cursor: 'pointer' }} title="解答を開いた瞬間に音声を自動再生">
                    <input
                      type="checkbox"
                      checked={settings.autoSpeakOnReveal}
                      onChange={(e) => setSettings((s) => ({ ...s, autoSpeakOnReveal: e.target.checked }))}
                    />
                    <span>自動音声</span>
                  </label>
                  <label className="row" style={{ gap: 4, cursor: 'pointer' }} title="解答表示後に左スワイプ=Again / 右スワイプ=Good">
                    <input
                      type="checkbox"
                      checked={settings.swipeEnabled}
                      onChange={(e) => setSettings((s) => ({ ...s, swipeEnabled: e.target.checked }))}
                    />
                    <span>スワイプ</span>
                  </label>
                </div>
                <div className="row">
                  <select
                    aria-label="Session size"
                    value={String(settings.sessionSize)}
                    onChange={(e) => setSettings((s) => ({ ...s, sessionSize: Number(e.target.value) }))}
                  >
                    {[10, 20, 30, 50].map((n) => (
                      <option key={n} value={n}>
                        {n}問
                      </option>
                    ))}
                  </select>
                  <button className="btn" onClick={() => startSession()}>
                    再開
                  </button>
                </div>
              </div>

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
                  <div className="row" style={{ justifyContent: 'center', gap: 12, marginBottom: 16 }}>
                    <div className="subbox mono">Reviewed: {sessionTimes.length}</div>
                    <div className="subbox mono">Avg: {avgSec}s/card</div>
                    <div className="subbox mono">Weak/Slow: {sessionWeak.length}</div>
                  </div>
                  <div className="row" style={{ justifyContent: 'center' }}>
                    {sessionWeak.length > 0 && (
                      <button className="btn" onClick={() => startSession(track, settings.learningMode, sessionWeak)}>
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
                  <div className="card stage" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
                    <div>
                      <div className="row-between mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
                        <div className="row" style={{ gap: 6 }}>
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

                      {/* MODE 1: VOCAB (Prompt hides IPA/Pinyin & Stress/Tones until revealed) */}
                      {settings.learningMode === 'vocab' && (
                        <div>
                          <div className="prompt-main">
                            {normalizedDirection === 'ja-target'
                              ? currentItem.meaningJa || currentItem.nuanceEn
                              : currentItem.headword}
                          </div>
                          <div style={{ fontSize: 13, color: 'var(--subtle)' }}>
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
                          <div className="prompt-main" style={{ fontSize: 'clamp(18px, 3.2vw, 24px)' }}>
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

                      {/* MODE 3: PATTERN (Chunk / Word-Order Assembly) */}
                      {settings.learningMode === 'pattern' && patternPuzzle && (
                        <div>
                          <div style={{ fontSize: 15, fontWeight: 600, marginTop: 12 }}>
                            {currentItem.meaningJa || currentItem.nuanceEn || currentItem.headword}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--subtle)', marginTop: 2 }}>
                            語順チャンクをタップして文を組み立ててください（頭の中で構成して即判定も可）
                          </div>

                          <div className="pattern-tray">
                            {patternSelected.length === 0 ? (
                              <span style={{ fontSize: 12, color: 'var(--subtle)' }}>下のチャンクをタップして並べる…</span>
                            ) : (
                              patternSelected.map((tile) => (
                                <button
                                  key={tile.id}
                                  className="pattern-tile placed"
                                  onClick={() => setPatternSelected((prev) => prev.filter((t) => t.id !== tile.id))}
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
                        </div>
                      )}

                      {/* MODE 4: ECHO */}
                      {settings.learningMode === 'echo' && (
                        <div style={{ padding: '16px 0' }}>
                          <button
                            className="btn btn-primary"
                            style={{ padding: '12px 18px', fontSize: 14 }}
                            onClick={() => speakText(currentItem.example || currentItem.headword, settings.speechRate, lang)}
                          >
                            もう一度聴く ({settings.speechRate}x) [A]
                          </button>
                          <p style={{ fontSize: 13, color: 'var(--subtle)', marginTop: 10 }}>
                            音だけを聴いて頭の中（または口頭）で再構成してから解答を開いてください。
                          </p>
                        </div>
                      )}

                      {/* MODE 5: SHADOW (Model Audio + Voice Record & Compare) */}
                      {settings.learningMode === 'shadow' && (
                        <div style={{ padding: '14px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <div className="row">
                            <button
                              className="btn btn-primary"
                              style={{ padding: '11px 16px', fontSize: 13 }}
                              onClick={() => speakText(currentItem.example || currentItem.headword, settings.speechRate, lang)}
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
                              <button className="btn" style={{ padding: '11px 14px', fontSize: 13 }} onClick={playRecordedAudio}>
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

                      {/* MODE 6: RSVP CHUNK READER */}
                      {settings.learningMode === 'rsvp' && (
                        <div>
                          <div className="rsvp-stage">
                            <div className="rsvp-chunk">{rsvpChunks[rsvpIdx] || ''}</div>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--subtle)', marginTop: 8 }}>
                              chunk {Math.min(rsvpIdx + 1, rsvpChunks.length)} / {rsvpChunks.length} · {settings.rsvpWpm} WPM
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
                              {rsvpPlaying ? '一時停止' : rsvpIdx >= rsvpChunks.length - 1 ? '最初から再生' : '再生'}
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

                      {/* REVEAL AREA (IPA/Pinyin + Stress/Tones + Connected Speech appear ONLY after reveal) */}
                      {revealed && (
                        <div className="reveal-box">
                          <div>
                            <div className="row-between">
                              <span className="mono" style={{ fontSize: 10, textTransform: 'uppercase', color: 'var(--subtle)' }}>
                                Answer · {packMeta.phoneticsLabel}
                              </span>
                              {settings.swipeEnabled && (
                                <span className="mono" style={{ fontSize: 10, color: 'var(--subtle)' }}>
                                  ← Again / Good →
                                </span>
                              )}
                            </div>
                            <div className="row" style={{ alignItems: 'baseline', gap: 10, marginTop: 2 }}>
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
                            {!((settings.learningMode === 'echo' || settings.learningMode === 'shadow') && settings.echoHideJa) &&
                              currentItem.meaningJa && (
                                <div style={{ fontSize: 15, marginTop: 4 }}>{currentItem.meaningJa}</div>
                              )}
                            {currentItem.clozeNote && settings.learningMode === 'cloze' && (
                              <div style={{ fontSize: 12, color: 'var(--accent)', marginTop: 4 }}>
                                {currentItem.clozeNote}
                              </div>
                            )}
                            {currentItem.nuanceEn && (
                              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>{currentItem.nuanceEn}</div>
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
                                "{currentItem.example}"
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

                  {/* Sticky Thumb Dock (always reachable on mobile) */}
                  <div className="thumb-dock">
                    <div className="thumb-dock-inner">
                      {!revealed ? (
                        <div className="row" style={{ gap: 8 }}>
                          <button
                            className="btn"
                            style={{ padding: '13px 14px' }}
                            onClick={() => setHintLevel((h) => Math.min(2, h + 1))}
                          >
                            Hint [H]
                          </button>
                          <button
                            className="btn btn-primary"
                            style={{ flex: 1, padding: '13px 14px', fontSize: 14 }}
                            onClick={handleReveal}
                          >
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

          {view === 'library' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
                            {p ? `step ${p.intervalStep} · ${((p.avgResponseMs || 0) / 1000).toFixed(1)}s` : 'unseen'}
                          </span>
                        </div>
                      </div>
                      {it.meaningJa && <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>{it.meaningJa}</div>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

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
                {importMsg && <div className="mono" style={{ fontSize: 12, color: 'var(--good)' }}>{importMsg}</div>}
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
