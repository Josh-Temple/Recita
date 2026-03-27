import { useMemo, useState } from 'react';
import { HomePage } from './pages/HomePage';
import { RecallPage } from './pages/RecallPage';
import { ReviewPage } from './pages/ReviewPage';
import { LibraryPage } from './pages/LibraryPage';
import { DetailPage } from './pages/DetailPage';
import { ItemRepository } from './repositories/ItemRepository';
import { ProgressRepository } from './repositories/ProgressRepository';
import { ReviewScheduler } from './services/ReviewScheduler';
import { SessionQueueBuilder, type SessionCard } from './services/SessionQueueBuilder';
import type { Item, ItemFamily, Rating } from './domain/types';

type Route =
  | { name: 'home' }
  | { name: 'recall' }
  | { name: 'review' }
  | { name: 'library' }
  | { name: 'detail'; itemId: string };

const itemRepo = new ItemRepository();
const progressRepo = new ProgressRepository();
const scheduler = new ReviewScheduler();
const queueBuilder = new SessionQueueBuilder();

export default function App(): JSX.Element {
  const allItems = useMemo(() => itemRepo.getPublishedItems(), []);
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [sessionQueue, setSessionQueue] = useState<SessionCard[]>([]);
  const [sessionIndex, setSessionIndex] = useState(0);
  const [hintLevel, setHintLevel] = useState(0);
  const [revealed, setRevealed] = useState(false);

  const progressMap = progressRepo.getAllProgress();
  const dueIds = progressRepo.getDueItemIds(new Date().toISOString().slice(0, 10));
  const dueItems = dueIds.map((id) => itemRepo.getById(id)).filter(Boolean) as Item[];
  const recentMisses = progressRepo
    .getRecentMisses()
    .map((id) => itemRepo.getById(id))
    .filter(Boolean) as Item[];

  const currentCard = sessionQueue[sessionIndex];
  const currentItem = currentCard ? itemRepo.getById(currentCard.itemId) : undefined;

  const startSession = (focusedFamily?: ItemFamily, dueOnly = false): void => {
    const base = dueOnly ? dueItems : allItems;
    const priorityIds = dueOnly ? [] : [...dueIds, ...recentMisses.map((item) => item.id)];
    const queue = queueBuilder.build(base, focusedFamily, priorityIds);
    setSessionQueue(queue);
    setSessionIndex(0);
    setHintLevel(0);
    setRevealed(false);
    setRoute({ name: 'recall' });
  };

  const goNext = (): void => {
    const nextIndex = sessionIndex + 1;
    if (nextIndex >= sessionQueue.length) {
      setRoute({ name: 'home' });
      return;
    }
    setSessionIndex(nextIndex);
    setHintLevel(0);
    setRevealed(false);
  };

  const rateItem = (rating: Rating): void => {
    if (!currentItem) return;
    const nowIso = new Date().toISOString();
    const nextReviewDate = scheduler.nextReviewDate(rating);
    const existing = progressMap[currentItem.id];

    progressRepo.upsert({
      itemId: currentItem.id,
      nextReviewDate,
      lastReviewedAt: nowIso,
      lastRating: rating,
      misses: (existing?.misses ?? 0) + (rating === 'hard' ? 1 : 0),
      reviewCount: (existing?.reviewCount ?? 0) + 1,
    });

    progressRepo.addEvent({ itemId: currentItem.id, rating, reviewedAt: nowIso });

    setSessionQueue((prev) => queueBuilder.reinsert(prev, sessionIndex, currentItem.id, rating));
    goNext();
  };

  if (route.name === 'home') {
    return (
      <HomePage
        dueCount={dueItems.length}
        recentMissesCount={recentMisses.length}
        onStartRecall={() => startSession()}
        onOpenReview={() => setRoute({ name: 'review' })}
        onOpenLibrary={() => setRoute({ name: 'library' })}
        onContinue={() => (sessionQueue.length > sessionIndex ? setRoute({ name: 'recall' }) : startSession())}
        onFamilyDrill={(family) => startSession(family)}
      />
    );
  }

  if (route.name === 'review') {
    return (
      <ReviewPage
        dueItems={dueItems}
        recentMisses={recentMisses}
        onPracticeDue={() => startSession(undefined, true)}
        onOpenItem={(itemId) => setRoute({ name: 'detail', itemId })}
        onBack={() => setRoute({ name: 'home' })}
      />
    );
  }

  if (route.name === 'library') {
    return <LibraryPage items={allItems} onOpenItem={(itemId) => setRoute({ name: 'detail', itemId })} onBack={() => setRoute({ name: 'home' })} />;
  }

  if (route.name === 'detail') {
    const item = itemRepo.getById(route.itemId);
    if (!item) {
      return (
        <HomePage
          dueCount={dueItems.length}
          recentMissesCount={recentMisses.length}
          onStartRecall={() => startSession()}
          onOpenReview={() => setRoute({ name: 'review' })}
          onOpenLibrary={() => setRoute({ name: 'library' })}
          onContinue={() => startSession()}
          onFamilyDrill={(family) => startSession(family)}
        />
      );
    }

    return <DetailPage item={item} progress={progressMap[item.id]} onBack={() => setRoute({ name: 'library' })} />;
  }

  if (!currentItem) {
    return (
      <HomePage
        dueCount={dueItems.length}
        recentMissesCount={recentMisses.length}
        onStartRecall={() => startSession()}
        onOpenReview={() => setRoute({ name: 'review' })}
        onOpenLibrary={() => setRoute({ name: 'library' })}
        onContinue={() => startSession()}
        onFamilyDrill={(family) => startSession(family)}
      />
    );
  }

  return (
    <RecallPage
      item={currentItem}
      progressLabel={`${sessionIndex + 1}/${sessionQueue.length}${currentCard.source === 'reinsertion' ? ' · retry' : ''}`}
      hintLevel={hintLevel}
      revealed={revealed}
      onHint={() => setHintLevel((prev) => Math.min(prev + 1, 2))}
      onReveal={() => setRevealed(true)}
      onRate={rateItem}
      onBack={() => setRoute({ name: 'home' })}
    />
  );
}
