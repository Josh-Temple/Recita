import type { Item, ItemProgress } from '../domain/types';
import { Layout } from '../components/Layout';

interface DetailPageProps {
  item: Item;
  progress?: ItemProgress;
  onBack: () => void;
}

export function DetailPage({ item, progress, onBack }: DetailPageProps): JSX.Element {
  return (
    <Layout title="Item detail" actions={<button onClick={onBack}>Back</button>}>
      <div className="stack card">
        <p className="target">{item.target}</p>
        <p><strong>Family:</strong> {item.family}</p>
        <p><strong>Type:</strong> {item.itemType}</p>
        <p><strong>Frame:</strong> {item.frame}</p>
        <p><strong>Slots:</strong> {item.slots.join(' / ')}</p>
        <ul>
          {item.variations.map((variation) => <li key={variation}>{variation}</li>)}
        </ul>
        <p className="muted">{item.practiceNote}</p>
        {progress ? (
          <section>
            <h2>Review history</h2>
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
