# LEXIS

Zero-bloat, fast-recall English training PWA consolidating assets from `Parla`, `Lilt`, `Recita`, and `Echoir` with a dedicated **TOEIC 900+** vocabulary & cloze track.

## Modes
- **Vocab**: Fast self-rating recall (`Prompt -> Reveal with IPA/stress/paraphrase/contrast -> Rate`, 0ms transition, 2-choice or 4-choice, optional typing check).
- **Cloze**: TOEIC Part 5/6 style context fill-in & paraphrase drill.
- **Echo**: Audio-first listening & oral reconstruction (Echoir corpus + track examples, speed 0.8x/1.0x/1.2x, English-only toggle).

## Built-in Corpus (502 items)
- `TOEIC 900+`: 100 high-level business/contract/paraphrase items with IPA, syllable stress, and Part 5/6 cloze items
- `Drama`: 10 spoken expressions with IPA & stress
- `News`: 10 headline/editorial terms with IPA & stress
- `Core`: 226 items recovered from `Parla` (150), `Lilt` (32), and `Recita` (44)
- `Echoir`: 156 literary listening/reconstruction sentences

## Development
```bash
npm install
npm run dev
npm run test
npm run build
```
