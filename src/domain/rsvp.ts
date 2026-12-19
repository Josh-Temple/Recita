const BREAK_AFTER = new Set([',', ';', ':', '—', '–', '.', '!', '?']);
const BREAK_BEFORE = new Set(['that', 'which', 'who', 'where', 'when', 'while', 'although', 'because', 'after', 'before', 'during', 'despite', 'following', 'pending', 'to', 'for', 'with', 'from', 'in', 'on', 'by']);

export function chunkSentence(text: string): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 3) return words.length ? [words.join(' ')] : [];

  const chunks: string[] = [];
  let buf: string[] = [];

  for (const w of words) {
    const lower = w.toLowerCase().replace(/[^a-z]/g, '');
    if (buf.length >= 2 && BREAK_BEFORE.has(lower)) {
      chunks.push(buf.join(' '));
      buf = [w];
      continue;
    }
    buf.push(w);
    const endsPunct = BREAK_AFTER.has(w.slice(-1));
    if (buf.length >= 3 || (endsPunct && buf.length >= 2)) {
      chunks.push(buf.join(' '));
      buf = [];
    }
  }
  if (buf.length) chunks.push(buf.join(' '));
  return chunks;
}
