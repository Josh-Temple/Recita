import type { Item, ItemFamily, Rating } from '../domain/types';

export interface SessionCard {
  itemId: string;
  source: 'base' | 'reinsertion';
}

export class SessionQueueBuilder {
  build(items: Item[], focusedFamily?: ItemFamily): SessionCard[] {
    const filtered = focusedFamily ? items.filter((item) => item.family === focusedFamily) : items;
    const pool = this.shuffle([...filtered]);

    if (!focusedFamily) {
      pool.sort((a, b) => (a.family > b.family ? 1 : -1));
    }

    return pool.slice(0, 12).map((item) => ({ itemId: item.id, source: 'base' }));
  }

  reinsert(queue: SessionCard[], currentIndex: number, itemId: string, rating: Rating): SessionCard[] {
    const offset = rating === 'hard' ? 3 : rating === 'close' ? 6 : -1;
    if (offset < 0) return queue;

    const insertIndex = Math.min(queue.length, currentIndex + offset);
    const copy = [...queue];
    copy.splice(insertIndex, 0, { itemId, source: 'reinsertion' });
    return copy;
  }

  private shuffle<T>(array: T[]): T[] {
    for (let i = array.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
  }
}
