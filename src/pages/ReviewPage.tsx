import type { Item } from '../domain/types';
import { Layout } from '../components/Layout';

interface ReviewPageProps {
  dueItems: Item[];
  recentMisses: Item[];
  onPracticeDue: () => void;
  onOpenItem: (itemId: string) => void;
  onBack: () => void;
}

export function ReviewPage({ dueItems, recentMisses, onPracticeDue, onOpenItem, onBack }: ReviewPageProps): JSX.Element {
  return (
    <Layout title="Review" subtitle="Keep sessions short and meaningful." actions={<button onClick={onBack}>Home</button>}>
      <div className="stack">
        <button className="primary" onClick={onPracticeDue}>Practice due now ({dueItems.length})</button>

        <section className="stack page-divider">
          <p className="label">Due items</p>
          {dueItems.length === 0 ? <p className="muted">No due items today.</p> : null}
          {dueItems.map((item) => (
            <button key={item.id} onClick={() => onOpenItem(item.id)}>{item.target}</button>
          ))}
        </section>

        <section className="stack page-divider">
          <p className="label">Recent hard ratings</p>
          {recentMisses.length === 0 ? <p className="muted">No recent hard ratings.</p> : null}
          {recentMisses.map((item) => (
            <button key={item.id} onClick={() => onOpenItem(item.id)}>{item.target}</button>
          ))}
        </section>
      </div>
    </Layout>
  );
}
