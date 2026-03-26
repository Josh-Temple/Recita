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
    <Layout title="Review" actions={<button onClick={onBack}>Home</button>}>
      <div className="stack">
        <button className="primary" onClick={onPracticeDue}>Practice due now ({dueItems.length})</button>
        <section className="card">
          <h2>Due items</h2>
          {dueItems.length === 0 ? <p className="muted">No due items today.</p> : null}
          {dueItems.map((item) => (
            <button key={item.id} onClick={() => onOpenItem(item.id)}>{item.target}</button>
          ))}
        </section>
        <section className="card">
          <h2>Recent misses</h2>
          {recentMisses.length === 0 ? <p className="muted">No misses yet.</p> : null}
          {recentMisses.map((item) => (
            <button key={item.id} onClick={() => onOpenItem(item.id)}>{item.target}</button>
          ))}
        </section>
      </div>
    </Layout>
  );
}
