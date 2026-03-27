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
    <Layout title="Recita" subtitle="Daily oral recall for reusable English frames.">
      <div className="stack">
        <button className="primary" onClick={props.onStartRecall}>Start recall now</button>
        <p className="muted">Fast loop: cue → say aloud → reveal → rate.</p>

        <section className="stack page-divider">
          <button onClick={props.onOpenReview}>Review due ({props.dueCount})</button>
          <button onClick={props.onContinue}>Continue session</button>
          <button onClick={props.onOpenLibrary}>Open library</button>
          <p className="muted">Recent misses: {props.recentMissesCount}</p>
        </section>

        <section className="stack page-divider">
          <p className="label">Practice by family</p>
          <div className="family-grid">
            {families.map((family) => (
              <button key={family.id} onClick={() => props.onFamilyDrill(family.id)}>
                {family.label}
              </button>
            ))}
          </div>
        </section>
      </div>
    </Layout>
  );
}
