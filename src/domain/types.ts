export type LanguageId = 'en' | 'zh';
export type TrackId = string;
export type LearningMode = 'vocab' | 'cloze' | 'echo' | 'rsvp' | 'pattern' | 'shadow';
export type JudgeMode = 'self' | 'type';
export type RatingScale = '2' | '4';
export type Direction = 'target-ja' | 'ja-target' | 'en-ja' | 'ja-en';
export type Rating = 'again' | 'hard' | 'good' | 'easy';
export type StudyPresetId = 'commute' | 'home_speak' | 'weak_blitz';

export interface LexisItem {
  id: string;
  lang?: LanguageId;
  track: string;
  source: string;
  kind: string;
  headword: string;
  /** IPA for English; Pinyin with tone marks for Chinese */
  ipa?: string;
  /** Stressed-syllable guide for English; numeric tone pattern (e.g. 1-3-3-2) for Chinese */
  stress?: string;
  /** Linking/reduction for English; tone sandhi / er-hua / spoken change for Chinese */
  connectedSpeech?: string;
  meaningJa: string;
  nuanceEn?: string;
  pattern?: string;
  collocations?: string[];
  paraphrase?: string[];
  contrast?: string[];
  example?: string;
  cloze?: string;
  clozeAnswer?: string;
  clozeNote?: string;
  register?: string;
  difficulty?: number;
  tags?: string[];
}

export interface ProgressRecord {
  intervalStep: number;
  lapses: number;
  reps: number;
  streak: number;
  avgResponseMs?: number;
  slowCount?: number;
  firstSeenAt?: string;
  dueAt: string;
  lastRatedAt: string;
  updatedAt?: string;
}

export interface SessionCard {
  itemId: string;
  reinserted: boolean;
}

export interface SavedImmersionDoc {
  id: string;
  lang: LanguageId;
  title: string;
  rawText: string;
  createdAt: string;
  updatedAt: string;
  initialCoveragePct: number;
}

export interface AppSettings {
  language: LanguageId;
  learningMode: LearningMode;
  judgeMode: JudgeMode;
  scale: RatingScale;
  direction: Direction;
  sessionSize: number;
  dailyNewLimit: number;
  speechRate: number;
  echoHideJa: boolean;
  /** @deprecated Legacy v5.1 field migrated into autoSpeakModes */
  autoSpeakOnPrompt?: boolean;
  autoSpeakOnReveal: boolean;
  autoSpeakModes: Record<LearningMode, boolean>;
  voiceNameEn: string;
  voiceNameZh: string;
  shadowShowScript: boolean;
  showLatencyFeedback: boolean;
  swipeEnabled: boolean;
  slowThresholdMs: number;
  rsvpWpm: number;
  dark: boolean;
  updatedAt?: string;
}
