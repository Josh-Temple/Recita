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

export function RecallPage(props: RecallPageProps): JSX.Element {
  const hint = getHint(props.item, props.hintLevel);

  return (
    <Layout
      title="Recall"
      subtitle={props.progressLabel}
      actions={<button onClick={props.onBack}>Home</button>}
    >
      <div className="stack">
        <section className="card cue">
          {props.item.itemType === 'pair' ? <p className="pair">A: {props.item.promptLine}</p> : null}
          <p><strong>{props.item.cue.intent}</strong></p>
          <p>{props.item.cue.situation}</p>
        </section>

        {!props.revealed ? (
          <div className="stack">
            <button onClick={props.onHint}>Hint</button>
            {hint ? <p className="hint">{hint}</p> : <p className="muted">Say it aloud from memory, then reveal.</p>}
            <button className="primary" onClick={props.onReveal}>Reveal</button>
          </div>
        ) : (
          <section className="card reveal">
            <p className="target">{props.item.target}</p>
            <p><strong>Frame:</strong> {props.item.frame}</p>
            <ul>
              {props.item.variations.slice(0, 2).map((variation) => (
                <li key={variation}>{variation}</li>
              ))}
            </ul>
            <p className="muted">{props.item.practiceNote}</p>
            <div className="ratings">
              <button onClick={() => props.onRate('easy')}>Easy</button>
              <button onClick={() => props.onRate('close')}>Close</button>
              <button onClick={() => props.onRate('hard')}>Hard</button>
            </div>
          </section>
        )}
      </div>
    </Layout>
  );
}
