import type { Item, ItemFamily, ItemType } from '../domain/types';
import { items } from '../data/items';

export class ItemRepository {
  getPublishedItems(): Item[] {
    return items.filter((item) => item.status.published);
  }

  getById(id: string): Item | undefined {
    return this.getPublishedItems().find((item) => item.id === id);
  }

  getByFamily(family: ItemFamily): Item[] {
    return this.getPublishedItems().filter((item) => item.family === family);
  }

  getByType(itemType: ItemType): Item[] {
    return this.getPublishedItems().filter((item) => item.itemType === itemType);
  }
}
