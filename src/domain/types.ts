export type ItemType = 'frame' | 'sentence' | 'pair';

export type ItemFamily =
  | 'soft_refusal'
  | 'clarification'
  | 'polite_request'
  | 'soft_opinion';

export type Rating = 'easy' | 'close' | 'hard';

export interface Cue {
  intent: string;
  situation: string;
  partial?: string;
  first_words?: string;
}

export interface Item {
  id: string;
  itemType: ItemType;
  family: ItemFamily;
  target: string;
  promptLine?: string;
  cue: Cue;
  frame: string;
  slots: string[];
  variations: string[];
  practiceNote: string;
  difficulty: number;
  status: { published: boolean };
}

export interface ItemProgress {
  itemId: string;
  nextReviewDate: string;
  lastReviewedAt?: string;
  lastRating?: Rating;
  misses: number;
  reviewCount: number;
}

export interface ReviewEvent {
  itemId: string;
  rating: Rating;
  reviewedAt: string;
}
