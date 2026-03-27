import type { ItemProgress, ReviewEvent } from '../domain/types';

const PROGRESS_KEY = 'recita.progress.v1';
const EVENTS_KEY = 'recita.events.v1';

let memoryProgress: Record<string, ItemProgress> = {};
let memoryEvents: ReviewEvent[] = [];

function canUseLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export class ProgressRepository {
  getAllProgress(): Record<string, ItemProgress> {
    if (!canUseLocalStorage()) return memoryProgress;

    try {
      const raw = localStorage.getItem(PROGRESS_KEY);
      if (!raw) return {};
      return JSON.parse(raw) as Record<string, ItemProgress>;
    } catch {
      return memoryProgress;
    }
  }

  upsert(itemProgress: ItemProgress): void {
    const all = this.getAllProgress();
    const updated = { ...all, [itemProgress.itemId]: itemProgress };
    memoryProgress = updated;

    if (!canUseLocalStorage()) return;

    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify(updated));
    } catch {
      // Fallback to in-memory store if localStorage is unavailable.
    }
  }

  getRecentMisses(limit = 8): string[] {
    const events = this.getEvents();
    return events
      .filter((event) => event.rating === 'hard')
      .slice(-limit)
      .map((event) => event.itemId)
      .reverse();
  }

  getDueItemIds(todayIso: string): string[] {
    const all = Object.values(this.getAllProgress());
    return all
      .filter((progress) => progress.nextReviewDate <= todayIso)
      .map((progress) => progress.itemId);
  }

  getEvents(): ReviewEvent[] {
    if (!canUseLocalStorage()) return memoryEvents;

    try {
      const raw = localStorage.getItem(EVENTS_KEY);
      if (!raw) return [];
      return JSON.parse(raw) as ReviewEvent[];
    } catch {
      return memoryEvents;
    }
  }

  addEvent(event: ReviewEvent): void {
    const events = [...this.getEvents(), event].slice(-500);
    memoryEvents = events;

    if (!canUseLocalStorage()) return;

    try {
      localStorage.setItem(EVENTS_KEY, JSON.stringify(events));
    } catch {
      // Fallback to in-memory store if localStorage is unavailable.
    }
  }
}
