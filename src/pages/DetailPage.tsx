import type { Item, ItemProgress } from '../domain/types';
import { Layout } from '../components/Layout';

interface DetailPageProps {
  item: Item;
  progress?: ItemProgress;
  onBack: () => void;
}

export function DetailPage({ item, progress, onBack }: DetailPageProps): JSX.Element {
  return (
    <Layout title="Item detail" subtitle="Pattern-focused review." actions={<button onClick={onBack}>Back</button>}>
      <div className="stack">
        <section className="stack page-divider">
          <p className="target">{item.target}</p>
          <p><strong>Family:</strong> {item.family}</p>
          <p><strong>Type:</strong> {item.itemType}</p>
          <p><strong>Reusable frame:</strong> {item.frame}</p>
          <p><strong>Slots:</strong> {item.slots.join(' / ')}</p>
          <p><strong>Variation:</strong> {item.variations[0]}</p>
          <p className="muted">{item.practiceNote}</p>
        </section>

        {progress ? (
          <section className="stack page-divider">
            <p className="label">Review history</p>
            <p>Last rating: {progress.lastRating ?? 'none'}</p>
            <p>Last reviewed: {progress.lastReviewedAt ?? 'never'}</p>
            <p>Next review: {progress.nextReviewDate}</p>
            <p>Misses: {progress.misses}</p>
          </section>
        ) : (
          <p className="muted">No review history yet.</p>
        )}
      </div>
    </Layout>
  );
}
