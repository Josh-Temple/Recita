import type { ItemFamily } from '../domain/types';
import { Layout } from '../components/Layout';

interface HomePageProps {
  dueCount: number;
  recentMissesCount: number;
  onStartRecall: () => void;
  onOpenReview: () => void;
  onOpenLibrary: () => void;
  onContinue: () => void;
  onFamilyDrill: (family: ItemFamily) => void;
}

const families: { id: ItemFamily; label: string }[] = [
  { id: 'soft_refusal', label: 'Soft Refusal' },
  { id: 'clarification', label: 'Clarification' },
  { id: 'polite_request', label: 'Polite Request' },
  { id: 'soft_opinion', label: 'Soft Opinion' },
];

export function HomePage(props: HomePageProps): JSX.Element {
  return (
    <Layout title="Recita" subtitle="Say it from memory.">
      <div className="stack">
        <button className="primary" onClick={props.onStartRecall}>Start 3-minute recall</button>
        <button onClick={props.onOpenReview}>Review due items ({props.dueCount})</button>
        <button onClick={props.onContinue}>Continue where I left off</button>
        <button onClick={props.onOpenLibrary}>Open library</button>
        <section className="card">
          <h2>Practice by family</h2>
          <div className="family-grid">
            {families.map((family) => (
              <button key={family.id} onClick={() => props.onFamilyDrill(family.id)}>
                {family.label}
              </button>
            ))}
          </div>
        </section>
        <p className="muted">Recent misses: {props.recentMissesCount}</p>
      </div>
    </Layout>
  );
}
