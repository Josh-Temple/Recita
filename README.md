# Recita

Recita is a lightweight oral retrieval trainer for reusable English expressions and short sentence frames.

Live app: **https://recita-wine.vercel.app**

## MVP focus

- Say expressions aloud from memory (no typing required)
- Cue → recall → reveal → self-rate loop
- Same-session reinsertion for hard/close items
- Later-day review scheduling (easy: 4 days, close: 2 days, hard: 1 day)
- Mobile-first UI with minimal friction

## Tech stack

- React + TypeScript + Vite
- local-first persistence via `localStorage`
- Repository/service layer to keep UI decoupled from persistence and content internals

## Architecture

- `ItemRepository`: published item retrieval/filtering
- `ProgressRepository`: progress/events persistence and due/recent miss queries
- `ReviewScheduler`: simple interval scheduling by self-rating
- `SessionQueueBuilder`: session set construction and in-session reinsertion

## Pages

- Home
- Recall (primary)
- Review
- Library
- Detail

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## Deploy on Vercel (Vite preset)

Recita is deployable as a static Vite frontend and does not require SSR, backend APIs, or custom Vercel rewrites for the current MVP.

Use these Vercel settings:

- Framework Preset: `Vite`
- Install Command: `npm install`
- Build Command: `npm run build`
- Output Directory: `dist`

No `vercel.json` is required for the current architecture.

## GitHub About (recommended)

Set these values in the repository **About** section for better public presentation:

- **Description**: `A lightweight oral retrieval trainer for reusable English expressions and sentence frames.`
- **Website**: `https://recita-wine.vercel.app`
- **Topics**:
  - `english-learning`
  - `language-learning`
  - `retrieval-practice`
  - `speaking`
  - `oral-recall`
  - `react`
  - `vite`
