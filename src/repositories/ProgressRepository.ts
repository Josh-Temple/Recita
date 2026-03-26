import type { ItemProgress, ReviewEvent } from '../domain/types';

const PROGRESS_KEY = 'recita.progress.v1';
const EVENTS_KEY = 'recita.events.v1';

export class ProgressRepository {
  getAllProgress(): Record<string, ItemProgress> {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Record<string, ItemProgress>;
    } catch {
      return {};
    }
  }

  upsert(itemProgress: ItemProgress): void {
    const all = this.getAllProgress();
    all[itemProgress.itemId] = itemProgress;
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(all));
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
    const raw = localStorage.getItem(EVENTS_KEY);
    if (!raw) return [];
    try {
      return JSON.parse(raw) as ReviewEvent[];
    } catch {
      return [];
    }
  }

  addEvent(event: ReviewEvent): void {
    const events = this.getEvents();
    events.push(event);
    localStorage.setItem(EVENTS_KEY, JSON.stringify(events.slice(-500)));
  }
}
