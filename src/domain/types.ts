export type TrackId = 'toeic990' | 'drama' | 'news' | 'core' | 'echoir' | 'weak';
export type LearningMode = 'vocab' | 'cloze' | 'echo' | 'rsvp';
export type JudgeMode = 'self' | 'type';
export type RatingScale = '2' | '4';
export type Direction = 'en-ja' | 'ja-en';
export type Rating = 'again' | 'hard' | 'good' | 'easy';

export interface LexisItem {
  id: string;
  track: 'toeic990' | 'drama' | 'news' | 'core' | 'echoir';
  source: string;
  kind: string;
  headword: string;
  ipa?: string;
  stress?: string;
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
  dueAt: string;
  lastRatedAt: string;
}

export interface SessionCard {
  itemId: string;
  reinserted: boolean;
}

export interface AppSettings {
  learningMode: LearningMode;
  judgeMode: JudgeMode;
  scale: RatingScale;
  direction: Direction;
  sessionSize: number;
  speechRate: number;
  echoHideJa: boolean;
  autoSpeakOnReveal: boolean;
  swipeEnabled: boolean;
  slowThresholdMs: number;
  rsvpWpm: number;
  dark: boolean;
}
