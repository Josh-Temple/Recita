# LEXIS (Recita v3)

Zero-bloat, fast-recall English training PWA consolidating assets from `Parla`, `Lilt`, `Recita`, `Echoir`, and `rsvp-learning`.

- **Live PWA**: https://josh-temple.github.io/Recita/

## 4 Learning Modes
- **Vocab**: High-speed recall (`Prompt -> Reveal with IPA/stress/paraphrase/contrast -> Self-rate`, 0ms transition, 2/4 choices, optional typing check, sticky mobile thumb dock, swipe rating, auto-speak on reveal).
- **Cloze**: TOEIC Part 5/6 context fill-in & paraphrase drill.
- **Echo**: Audio-first listening & oral reconstruction (0.8x/1.0x/1.2x, English-only toggle, Drama connected-speech notes).
- **RSVP**: Meaning-chunk speed reading (180–500 WPM, play/pause, step back 1 chunk, full-text reveal & self-rate).

## Built-in Corpus (882 items)
- `TOEIC 900+`: 300 high-level items with IPA, syllable stress, collocations, paraphrases, contrasts, and Part 5/6 cloze items
- `Drama`: 100 spoken expressions with IPA, stress, and connected-speech linking/reduction notes
- `News`: 100 headline/editorial terms with IPA, stress, and cloze items
- `Core`: 226 items recovered from `Parla` (150), `Lilt` (32), and `Recita` (44), enriched with CMU-dict IPA & phrase stress
- `Echoir`: 156 literary listening/reconstruction sentences
- `Weak`: Automatic track collecting both lapsed items (`lapses >= 1`) and slow-recall items (`avgResponseMs >= 4.0s`)

## Backup & Hosting
- 1-tap JSON backup export & restore in `Library` and `Import`.
- Hosted via GitHub Pages (`gh-pages` branch) and compatible with Cloudflare Pages (`npm run build` -> `dist`).
