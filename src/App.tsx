import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BUILTIN_ITEMS } from './data/catalog';
import { speakText } from './domain/audio';
import { parseImportText } from './domain/importer';
import { buildSessionQueue, computeNextProgress, isDue, reinsertCard } from './domain/scheduler';
import type {
  AppSettings,
  LearningMode,
  LexisItem,
  ProgressRecord,
  Rating,
  SessionCard,
  TrackId,
} from './domain/types';

const STORAGE_KEY = 'lexis_pwa_v1';

const DEFAULT_SETTINGS: AppSettings = {
  learningMode: 'vocab',
  judgeMode: 'self',
  scale: '4',
  direction: 'en-ja',
  sessionSize: 20,
  speechRate: 1.0,
  echoHideJa: true,
  dark: false,
};

function loadPersisted(): {
  progress: Record<string, ProgressRecord>;
  customItems: LexisItem[];
  settings: AppSettings;
} {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { progress: {}, customItems: [], settings: DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return {
      progress: parsed.progress || {},
      customItems: parsed.customItems || [],
      settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
    };
  } catch {
    return { progress: {}, customItems: [], settings: DEFAULT_SETTINGS };
  }
}

function renderStress(stress: string) {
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

export default function App() {
  const initial = useMemo(loadPersisted, []);
  const [view, setView] = useState<'drill' | 'library' | 'import'>('drill');
  const [track, setTrack] = useState<TrackId>('toeic990');
  const [progress, setProgress] = useState<Record<string, ProgressRecord>>(initial.progress);
  const [customItems, setCustomItems] = useState<LexisItem[]>(initial.customItems);
  const [settings, setSettings] = useState<AppSettings>(initial.settings);

  const [queue, setQueue] = useState<SessionCard[]>([]);
  const [qIndex, setQIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [hintLevel, setHintLevel] = useState(0);
  const [typed, setTyped] = useState('');
  const [typeMatch, setTypeMatch] = useState<string>('');
  const [sessionTimes, setSessionTimes] = useState<number[]>([]);
  const [sessionWeak, setSessionWeak] = useState<string[]>([]);
  const [toast, setToast] = useState('');

  const [search, setSearch] = useState('');
  const [libFilter, setLibFilter] = useState<'all' | 'due' | 'weak' | 'unseen'>('all');
  const [importText, setImportText] = useState('');
  const [importTrack, setImportTrack] = useState<LexisItem['track']>('toeic990');
  const [importMsg, setImportMsg] = useState('');

  const shownAtRef = useRef<number>(Date.now());
  const allItems = useMemo(() => [...BUILTIN_ITEMS, ...customItems], [customItems]);
  const itemMap = useMemo(() => new Map(allItems.map((i) => [i.id, i])), [allItems]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', settings.dark);
  }, [settings.dark]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ progress, customItems, settings }));
    } catch {
      // ignore storage quota errors
    }
  }, [progress, customItems, settings]);

  function notify(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast(''), 2000);
  }

  function filterItemsForMode(items: LexisItem[], mode: LearningMode): LexisItem[] {
    if (mode === 'cloze') return items.filter((i) => Boolean(i.cloze));
    if (mode === 'echo') return items.filter((i) => Boolean(i.example || i.headword));
    return items.filter((i) => i.track !== 'echoir');
  }

  function getTrackItems(t: TrackId): LexisItem[] {
    if (t === 'weak') return allItems.filter((i) => (progress[i.id]?.lapses || 0) >= 1);
    return allItems.filter((i) => i.track === t);
  }

  function startSession(targetTrack = track, mode = settings.learningMode, forcedIds?: string[]) {
    let pool: LexisItem[];
    if (forcedIds && forcedIds.length) {
      const set = new Set(forcedIds);
      pool = allItems.filter((i) => set.has(i.id));
    } else {
      const base = getTrackItems(targetTrack);
      pool = filterItemsForMode(base, mode);
    }
    const nextQueue = buildSessionQueue(pool, progress, settings.sessionSize);
    setQueue(nextQueue);
    setQIndex(0);
    setRevealed(false);
    setHintLevel(0);
    setTyped('');
    setTypeMatch('');
    setSessionTimes([]);
    setSessionWeak([]);
    shownAtRef.current = Date.now();
  }

  useEffect(() => {
    startSession(track, settings.learningMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track, settings.learningMode, settings.sessionSize]);

  const currentEntry = queue[qIndex];
  const currentItem = currentEntry ? itemMap.get(currentEntry.itemId) : undefined;

  useEffect(() => {
    if (view === 'drill' && settings.learningMode === 'echo' && currentItem && !revealed) {
      speakText(currentItem.example || currentItem.headword, settings.speechRate);
    }
  }, [qIndex, view, settings.learningMode, currentItem?.id, revealed, settings.speechRate]);

  function handleReveal() {
    if (revealed || !currentItem) return;
    setRevealed(true);
    if (settings.judgeMode === 'type' && typed.trim()) {
      const target =
        settings.learningMode === 'cloze'
          ? (currentItem.clozeAnswer || currentItem.headword)
          : settings.direction === 'ja-en'
          ? currentItem.headword
          : currentItem.meaningJa;
      const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9\s]/g, '');
      const ok = norm(target).includes(norm(typed)) || norm(typed) === norm(target);
      setTypeMatch(ok ? 'OK — 自己判定へ進んでください' : '差分あり — 解答と見比べて判定してください');
    }
  }

  function handleRate(rating: Rating) {
    if (!currentItem) return;
    const elapsed = Math.min(30000, Math.max(200, Date.now() - shownAtRef.current));
    setSessionTimes((prev) => [...prev, elapsed]);

    const { record, reinsertOffset } = computeNextProgress(progress[currentItem.id], rating);
    setProgress((prev) => ({ ...prev, [currentItem.id]: record }));

    if (rating === 'again' || rating === 'hard') {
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
    shownAtRef.current = Date.now();
  }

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
      } else if (e.key.toLowerCase() === 'a' && currentItem) {
        const text =
          settings.learningMode === 'echo'
            ? currentItem.example || currentItem.headword
            : revealed && currentItem.example
            ? `${currentItem.headword}. ${currentItem.example}`
            : currentItem.headword;
        speakText(text, settings.speechRate);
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

  const dueCount = useMemo(() => allItems.filter((i) => isDue(progress[i.id])).length, [allItems, progress]);
  const weakCount = useMemo(() => allItems.filter((i) => (progress[i.id]?.lapses || 0) >= 1).length, [allItems, progress]);
  const avgSec = sessionTimes.length
    ? (sessionTimes.reduce((a, b) => a + b, 0) / sessionTimes.length / 1000).toFixed(1)
    : '--';

  const trackButtons: { id: TrackId; label: string }[] = [
    { id: 'toeic990', label: `TOEIC 900+ (${allItems.filter((i) => i.track === 'toeic990').length})` },
    { id: 'drama', label: `Drama (${allItems.filter((i) => i.track === 'drama').length})` },
    { id: 'news', label: `News (${allItems.filter((i) => i.track === 'news').length})` },
    { id: 'core', label: `Core (${allItems.filter((i) => i.track === 'core').length})` },
    { id: 'echoir', label: `Echoir (${allItems.filter((i) => i.track === 'echoir').length})` },
    { id: 'weak', label: `Weak (${weakCount})` },
  ];

  const libraryItems = useMemo(() => {
    let items = getTrackItems(track);
    if (libFilter === 'due') items = items.filter((i) => isDue(progress[i.id]));
    if (libFilter === 'weak') items = items.filter((i) => (progress[i.id]?.lapses || 0) >= 1);
    if (libFilter === 'unseen') items = items.filter((i) => !progress[i.id]);
    const q = search.trim().toLowerCase();
    if (q) {
      items = items.filter((i) =>
        [i.headword, i.meaningJa, i.nuanceEn || '', ...(i.paraphrase || []), ...(i.tags || [])]
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }
    return items;
  }, [track, libFilter, search, progress, allItems]);

  function handleImport() {
    const added = parseImportText(importText, importTrack);
    if (!added.length) {
      setImportMsg('取り込める行がありませんでした（JSONL または TSV を確認してください）');
      return;
    }
    setCustomItems((prev) => [...prev, ...added]);
    setImportText('');
    setImportMsg(`${added.length}件を追加しました`);
    setTrack(importTrack);
    notify(`${added.length}件を追加`);
  }

  function switchMode(mode: LearningMode) {
    setSettings((s) => ({ ...s, learningMode: mode }));
    if (mode === 'echo' && track === 'core') setTrack('echoir');
    if (mode === 'cloze' && (track === 'core' || track === 'echoir')) setTrack('toeic990');
    if (mode === 'vocab' && track === 'echoir') setTrack('toeic990');
  }

  return (
    <div className="wrap">
      <header className="header">
        <div className="brand">
          <span>LEXIS</span>
          <span className="badge mono">v0.2 PWA</span>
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
              ['vocab', 'Vocab 単語想起'],
              ['cloze', 'Cloze 穴埋め即答'],
              ['echo', 'Echo 音声再構成'],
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
          <span>{avgSec}s/card</span>
        </div>
      </section>

      {/* Track Bar */}
      <section className="row" style={{ paddingBottom: 10, overflowX: 'auto' }}>
        {trackButtons.map((t) => (
          <button key={t.id} className={`chip ${track === t.id ? 'active' : ''}`} onClick={() => setTrack(t.id)}>
            {t.label}
          </button>
        ))}
      </section>

      {view === 'drill' && (
        <>
          <div className="controls-bar row-between">
            <div className="row">
              {settings.learningMode !== 'echo' && (
                <label className="row" style={{ gap: 4 }}>
                  <span style={{ color: 'var(--subtle)' }}>判定</span>
                  <select
                    value={settings.judgeMode}
                    onChange={(e) => setSettings((s) => ({ ...s, judgeMode: e.target.value as 'self' | 'type' }))}
                  >
                    <option value="self">自己判定（最速）</option>
                    <option value="type">入力確認</option>
                  </select>
                </label>
              )}
              <label className="row" style={{ gap: 4 }}>
                <span style={{ color: 'var(--subtle)' }}>選択肢</span>
                <select
                  value={settings.scale}
                  onChange={(e) => setSettings((s) => ({ ...s, scale: e.target.value as '2' | '4' }))}
                >
                  <option value="4">4択</option>
                  <option value="2">2択</option>
                </select>
              </label>
              {settings.learningMode === 'vocab' && (
                <label className="row" style={{ gap: 4 }}>
                  <span style={{ color: 'var(--subtle)' }}>方向</span>
                  <select
                    value={settings.direction}
                    onChange={(e) => setSettings((s) => ({ ...s, direction: e.target.value as 'en-ja' | 'ja-en' }))}
                  >
                    <option value="en-ja">英 → 意味</option>
                    <option value="ja-en">意味 → 英</option>
                  </select>
                </label>
              )}
              {settings.learningMode === 'echo' && (
                <>
                  <label className="row" style={{ gap: 4 }}>
                    <span style={{ color: 'var(--subtle)' }}>速度</span>
                    <select
                      value={String(settings.speechRate)}
                      onChange={(e) => setSettings((s) => ({ ...s, speechRate: Number(e.target.value) }))}
                    >
                      <option value="0.8">0.8x</option>
                      <option value="1">1.0x</option>
                      <option value="1.2">1.2x</option>
                    </select>
                  </label>
                  <label className="row" style={{ gap: 4, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={settings.echoHideJa}
                      onChange={(e) => setSettings((s) => ({ ...s, echoHideJa: e.target.checked }))}
                    />
                    <span>日本語なし</span>
                  </label>
                </>
              )}
            </div>
            <div className="row">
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
              <div className="row" style={{ justifyContent: 'center', gap: 16, marginBottom: 16 }}>
                <div className="subbox mono">Reviewed: {sessionTimes.length}</div>
                <div className="subbox mono">Avg: {avgSec}s/card</div>
                <div className="subbox mono">Re-queued: {sessionWeak.length}</div>
              </div>
              <div className="row" style={{ justifyContent: 'center' }}>
                {sessionWeak.length > 0 && (
                  <button className="btn" onClick={() => startSession(track, settings.learningMode, sessionWeak)}>
                    落とした語だけ回す ({sessionWeak.length})
                  </button>
                )}
                <button className="btn btn-primary" onClick={() => startSession()}>
                  次のセッションへ
                </button>
              </div>
            </div>
          ) : currentItem ? (
            <div className="card stage">
              <div>
                <div className="row-between mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
                  <div className="row" style={{ gap: 6 }}>
                    <span className="badge">{currentItem.source}</span>
                    <span className="badge">{currentItem.kind}</span>
                    {currentEntry.reinserted && (
                      <span className="badge" style={{ color: 'var(--again)' }}>
                        REINSERT
                      </span>
                    )}
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    <span>
                      {qIndex + 1} / {queue.length}
                    </span>
                    <button
                      className="btn"
                      onClick={() =>
                        speakText(
                          settings.learningMode === 'echo'
                            ? currentItem.example || currentItem.headword
                            : revealed && currentItem.example
                            ? `${currentItem.headword}. ${currentItem.example}`
                            : currentItem.headword,
                          settings.speechRate
                        )
                      }
                    >
                      音声 [A]
                    </button>
                  </div>
                </div>

                {/* PROMPT AREA (no IPA/stress before reveal!) */}
                {settings.learningMode === 'vocab' && (
                  <div>
                    <div className="prompt-main">
                      {settings.direction === 'ja-en'
                        ? currentItem.meaningJa || currentItem.nuanceEn
                        : currentItem.headword}
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--subtle)' }}>
                      {settings.direction === 'ja-en'
                        ? currentItem.register
                          ? `register: ${currentItem.register}`
                          : ''
                        : (currentItem.tags || []).slice(0, 3).map((t) => `#${t}`).join('  ')}
                    </div>
                  </div>
                )}

                {settings.learningMode === 'cloze' && (
                  <div>
                    <div className="prompt-main" style={{ fontSize: 'clamp(18px, 3vw, 24px)' }}>
                      {(currentItem.cloze || '').split('____').map((seg, i, arr) => (
                        <React.Fragment key={i}>
                          {seg}
                          {i < arr.length - 1 && (
                            <span className="cloze-blank">{revealed ? currentItem.clozeAnswer || currentItem.headword : '____'}</span>
                          )}
                        </React.Fragment>
                      ))}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
                      文脈から最適な語・言い換えを想起してください
                    </div>
                  </div>
                )}

                {settings.learningMode === 'echo' && (
                  <div style={{ padding: '18px 0' }}>
                    <button
                      className="btn btn-primary"
                      style={{ padding: '12px 18px', fontSize: 14 }}
                      onClick={() => speakText(currentItem.example || currentItem.headword, settings.speechRate)}
                    >
                      もう一度聴く ({settings.speechRate}x) [A]
                    </button>
                    <p style={{ fontSize: 13, color: 'var(--subtle)', marginTop: 10 }}>
                      音を聴いて頭の中（または声に出して）英文を再構成してから、解答を表示してください。
                    </p>
                  </div>
                )}

                {/* Hint */}
                {hintLevel > 0 && !revealed && (
                  <div className="subbox" style={{ marginTop: 12 }}>
                    <div>
                      Hint 1:{' '}
                      {settings.learningMode === 'echo'
                        ? `${(currentItem.example || currentItem.headword).split(' ').slice(0, 3).join(' ')} …`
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
                {settings.judgeMode === 'type' && settings.learningMode !== 'echo' && (
                  <div style={{ marginTop: 12 }}>
                    <input
                      type="text"
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      placeholder="入力して Enter で確認..."
                      style={{ width: '100%', padding: '9px 12px', fontSize: 14 }}
                    />
                    {typeMatch && (
                      <div className="mono" style={{ fontSize: 12, marginTop: 6, color: 'var(--accent)' }}>
                        {typeMatch}
                      </div>
                    )}
                  </div>
                )}

                {/* REVEAL AREA (IPA + Stress appear HERE after reveal) */}
                {revealed && (
                  <div className="reveal-box">
                    <div>
                      <div className="mono" style={{ fontSize: 10, textTransform: 'uppercase', color: 'var(--subtle)' }}>
                        Answer
                      </div>
                      <div className="row" style={{ alignItems: 'baseline', gap: 10, marginTop: 2 }}>
                        <span style={{ fontSize: 20, fontWeight: 700 }}>
                          {settings.learningMode === 'echo'
                            ? currentItem.example || currentItem.headword
                            : currentItem.headword}
                        </span>
                        {currentItem.ipa && (
                          <span className="mono" style={{ fontSize: 13, color: 'var(--muted)' }}>
                            {currentItem.ipa}
                          </span>
                        )}
                        {currentItem.stress && (
                          <span className="badge mono" style={{ fontSize: 12 }}>
                            {renderStress(currentItem.stress)}
                          </span>
                        )}
                      </div>
                      {!(settings.learningMode === 'echo' && settings.echoHideJa) && currentItem.meaningJa && (
                        <div style={{ fontSize: 15, marginTop: 4 }}>{currentItem.meaningJa}</div>
                      )}
                      {currentItem.clozeNote && settings.learningMode === 'cloze' && (
                        <div style={{ fontSize: 12, color: 'var(--accent)', marginTop: 4 }}>{currentItem.clozeNote}</div>
                      )}
                      {currentItem.nuanceEn && (
                        <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>{currentItem.nuanceEn}</div>
                      )}
                    </div>

                    {(currentItem.collocations?.length || currentItem.paraphrase?.length) ? (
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

                    {settings.learningMode !== 'echo' && currentItem.example && (
                      <div style={{ fontSize: 13, fontStyle: 'italic', color: 'var(--muted)' }}>
                        "{currentItem.example}"
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div style={{ paddingTop: 18 }}>
                {!revealed ? (
                  <div className="row" style={{ gap: 8 }}>
                    <button className="btn" style={{ padding: '12px 14px' }} onClick={() => setHintLevel((h) => Math.min(2, h + 1))}>
                      Hint [H]
                    </button>
                    <button className="btn btn-primary" style={{ flex: 1, padding: '12px 14px', fontSize: 14 }} onClick={handleReveal}>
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
          ) : null}

          <div className="kbd-footer mono">
            <span>[Space] 表示</span>
            <span>[1-4] 判定</span>
            <span>[H] ヒント</span>
            <span>[A] 音声</span>
          </div>
        </>
      )}

      {view === 'library' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="単語・意味・言い換え・タグで検索..."
              style={{ flex: 1, minWidth: 200, padding: '8px 10px' }}
            />
            <select value={libFilter} onChange={(e) => setLibFilter(e.target.value as typeof libFilter)}>
              <option value="all">すべて</option>
              <option value="due">復習期限 (Due)</option>
              <option value="weak">弱点 (Lapses ≥ 1)</option>
              <option value="unseen">未学習</option>
            </select>
          </div>
          <div className="mono" style={{ fontSize: 12, color: 'var(--subtle)' }}>
            {libraryItems.length} items
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {libraryItems.slice(0, 100).map((it) => {
              const p = progress[it.id];
              return (
                <div key={it.id} className="card" style={{ padding: 12 }}>
                  <div className="row-between">
                    <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                      <strong>{it.headword}</strong>
                      {it.ipa && <span className="mono" style={{ fontSize: 12, color: 'var(--subtle)' }}>{it.ipa}</span>}
                      {it.stress && <span className="mono" style={{ fontSize: 11 }}>{renderStress(it.stress)}</span>}
                    </div>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--subtle)' }}>
                      {it.source} · {p ? `step ${p.intervalStep} / lapse ${p.lapses}` : 'unseen'}
                    </span>
                  </div>
                  {it.meaningJa && <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>{it.meaningJa}</div>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {view === 'import' && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="row-between">
            <div>
              <strong>単語・フレーズの一括取り込み（JSONL / TSV）</strong>
              <div style={{ fontSize: 12, color: 'var(--subtle)', marginTop: 2 }}>
                収録資産: TOEIC 900+ (100) / Drama (10) / News (10) / Parla+Lilt+Recita (226) / Echoir (156) / 追加 ({customItems.length})
              </div>
            </div>
            <select value={importTrack} onChange={(e) => setImportTrack(e.target.value as LexisItem['track'])}>
              <option value="toeic990">TOEIC 900+</option>
              <option value="drama">Drama</option>
              <option value="news">News</option>
              <option value="core">Core</option>
            </select>
          </div>
          <textarea
            rows={7}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            className="mono"
            placeholder='{"headword":"prudent","ipa":"/ˈpruː.dənt/","stress":"PRU-dent","meaningJa":"慎重な、賢明な","cloze":"A ____ investor diversifies risk.","clozeAnswer":"prudent"}'
          />
          <div className="row-between">
            <div className="row">
              <button className="btn btn-primary" onClick={handleImport}>
                取り込む
              </button>
              <button
                className="btn"
                onClick={() => {
                  navigator.clipboard?.writeText(
                    'TOEIC 900+ 帯の単語を JSONL 形式（1行1JSON）で20件作成してください。キー: headword, ipa(第1アクセントˈ付き), stress(強勢大文字 例: com-MEN-su-rate), meaningJa, nuanceEn, collocations(配列), paraphrase(配列), contrast(配列), example, cloze(____穴埋め文), clozeAnswer, clozeNote, register, tags(配列)。'
                  );
                  notify('AI生成プロンプトをコピーしました');
                }}
              >
                AI生成プロンプトをコピー
              </button>
            </div>
            <button
              className="btn"
              style={{ color: 'var(--again)' }}
              onClick={() => {
                setProgress({});
                notify('学習進捗をリセットしました');
              }}
            >
              進捗リセット
            </button>
          </div>
          {importMsg && <div className="mono" style={{ fontSize: 12, color: 'var(--good)' }}>{importMsg}</div>}
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
