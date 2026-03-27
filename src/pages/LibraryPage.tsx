import type { Item, ItemType } from '../domain/types';
import { Layout } from '../components/Layout';

interface LibraryPageProps {
  items: Item[];
  onOpenItem: (itemId: string) => void;
  onBack: () => void;
}

export function LibraryPage({ items, onOpenItem, onBack }: LibraryPageProps): JSX.Element {
  const types: ItemType[] = ['frame', 'sentence', 'pair'];

  return (
    <Layout title="Library" subtitle="Reusable speaking patterns." actions={<button onClick={onBack}>Home</button>}>
      <div className="stack">
        {types.map((type) => (
          <section className="stack page-divider" key={type}>
            <p className="label">{type}</p>
            {items.filter((item) => item.itemType === type).map((item) => (
              <button key={item.id} onClick={() => onOpenItem(item.id)}>
                {item.family.replace('_', ' ')} · {item.target}
              </button>
            ))}
          </section>
        ))}
      </div>
    </Layout>
  );
}
