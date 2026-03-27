import type { Item, ItemFamily, Rating } from '../domain/types';

export interface SessionCard {
  itemId: string;
  source: 'base' | 'reinsertion';
}

export class SessionQueueBuilder {
  build(items: Item[], focusedFamily?: ItemFamily, priorityIds: string[] = []): SessionCard[] {
    const filtered = focusedFamily ? items.filter((item) => item.family === focusedFamily) : items;
    const prioritizedSet = new Set(priorityIds);

    const prioritized = filtered.filter((item) => prioritizedSet.has(item.id));
    const remaining = this.shuffle(filtered.filter((item) => !prioritizedSet.has(item.id)));

    const pool = [...prioritized, ...remaining];

    return pool.slice(0, 12).map((item) => ({ itemId: item.id, source: 'base' }));
  }

  reinsert(queue: SessionCard[], currentIndex: number, itemId: string, rating: Rating): SessionCard[] {
    const offset = rating === 'hard' ? 2 : rating === 'close' ? 4 : -1;
    if (offset < 0) return queue;

    const insertIndex = Math.min(queue.length, currentIndex + offset);
    const nextChunk = queue.slice(currentIndex + 1, currentIndex + 5);
    if (nextChunk.some((card) => card.itemId === itemId)) return queue;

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
