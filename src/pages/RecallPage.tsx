import type { Item, Rating } from '../domain/types';
import { Layout } from '../components/Layout';

interface RecallPageProps {
  item: Item;
  progressLabel: string;
  hintLevel: number;
  revealed: boolean;
  onHint: () => void;
  onReveal: () => void;
  onRate: (rating: Rating) => void;
  onBack: () => void;
}

function getHint(item: Item, hintLevel: number): string | null {
  if (hintLevel === 1) return item.frame;
  if (hintLevel === 2) return item.cue.first_words ?? item.target.split(' ').slice(0, 4).join(' ') + ' ...';
  return null;
}

function getHintButtonLabel(hintLevel: number): string {
  if (hintLevel === 0) return 'Hint: show frame';
  if (hintLevel === 1) return 'Hint: show first words';
  return 'Hints shown';
}

export function RecallPage(props: RecallPageProps): JSX.Element {
  const hint = getHint(props.item, props.hintLevel);

  return (
    <Layout
      title="Recall"
      subtitle={props.progressLabel}
      actions={<button onClick={props.onBack}>Home</button>}
    >
      <div className="stack">
        <section className="page-divider recall-cue">
          {props.item.itemType === 'pair' ? <p className="pair">A: {props.item.promptLine}</p> : null}
          <p className="label">Cue</p>
          <p className="cue-intent">{props.item.cue.intent}</p>
          <p className="muted">{props.item.cue.situation}</p>
        </section>

        {!props.revealed ? (
          <div className="stack">
            <button onClick={props.onHint} disabled={props.hintLevel >= 2}>
              {getHintButtonLabel(props.hintLevel)}
            </button>
            {hint ? <p className="hint">{hint}</p> : <p className="muted">Recall aloud, then reveal.</p>}
            <button className="primary" onClick={props.onReveal}>Reveal answer</button>
          </div>
        ) : (
          <section className="stack page-divider reveal-block">
            <p className="label">Target sentence</p>
            <p className="target">{props.item.target}</p>
            <p><strong>Reusable frame:</strong> {props.item.frame}</p>
            <p><strong>Variation:</strong> {props.item.variations[0]}</p>
            {props.item.itemType === 'pair' ? <p><strong>Transfer:</strong> swap the final detail and keep the same reply frame.</p> : null}
            <p className="muted">{props.item.practiceNote}</p>
            <p className="label">How was your recall?</p>
            <div className="ratings">
              <button onClick={() => props.onRate('easy')}>Easy ✅</button>
              <button onClick={() => props.onRate('close')}>Close ↺</button>
              <button onClick={() => props.onRate('hard')}>Hard 🔁</button>
            </div>
          </section>
        )}
      </div>
    </Layout>
  );
}
