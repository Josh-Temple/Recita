# LEXIS Handoff

## Current Status
- Consolidated Vite + React 18 + TypeScript PWA scaffold with 502 built-in items across 5 tracks (`toeic990`, `drama`, `news`, `core`, `echoir`) plus automatic `weak` track.
- Implemented 3 fast-tempo modes: `Vocab` (IPA/stress revealed only after answer), `Cloze` (TOEIC Part 5/6 context recall), and `Echo` (audio-first reconstruction).
- Unified Parla staircase SRS `[0, 1, 3, 7, 14, 30]` days with Recita in-session reinsertion (`again` +2, `hard` +4) and Ingrain-style JSONL/TSV bulk import.
