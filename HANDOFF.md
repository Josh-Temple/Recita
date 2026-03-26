# HANDOFF

## What was completed

- Built a standalone React + TypeScript web app for oral recall practice.
- Implemented Recall-first flow:
  - cue display
  - optional hints (frame, first words)
  - reveal target
  - show frame + quick variations
  - self-rating (easy/close/hard)
- Implemented same-session reinsertion logic:
  - hard: +3 cards
  - close: +6 cards
  - easy: no immediate reinsertion
- Implemented lightweight spaced review scheduling:
  - easy: 4 days
  - close: 2 days
  - hard: 1 day
- Added core pages:
  - Home, Recall, Review, Library, Detail
- Added repository/service abstractions to keep UI independent from static JSON/localStorage internals.
- Seeded MVP content with 40 items across families:
  - soft_refusal
  - clarification
  - polite_request
  - soft_opinion
  - mostly frame/sentence, small number of pair items.

## Key files

- `src/data/items.ts`: content corpus
- `src/repositories/ItemRepository.ts`
- `src/repositories/ProgressRepository.ts`
- `src/services/ReviewScheduler.ts`
- `src/services/SessionQueueBuilder.ts`
- `src/App.tsx`
- `src/pages/*`

## Next suggested steps

1. Add focused Family Review mode inside Review page (currently due + recent misses list and practice due now).
2. Add optional Fade mode as secondary practice mode.
3. Improve session mix to avoid adjacent same-family items in general mode more explicitly.
4. Add lightweight badges/metrics on Home (streak, items reviewed today).
5. Add IndexedDB adapter while preserving repository interfaces.
6. Add import/export progress backup.

## Notes for next session

- Routing is state-based in `App.tsx` (no `react-router` yet) to keep MVP lightweight.
- Progress reads happen per render; this is acceptable for MVP scale but could be wrapped with a state store/context later.
- If adding audio in future, keep retrieval loop unchanged and make audio optional enrichment only.
