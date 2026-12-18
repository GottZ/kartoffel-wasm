// Splitting a phonemized text into the pieces the page synthesizes one after another.
//
// The original synthesizes the whole text in one pass. The page phonemizes the whole text the same
// way and then cuts the token sequence after sentence-final punctuation, so the first sentence can
// play while the next one is computed. Each piece gets its own <bos> and <eos>, as if it had been
// phonemized alone. A piece longer than MAX_TOKENS (the model was trained on at most 512 tokens)
// is cut again at the last clause punctuation, or failing that at the last word boundary.

export const BOS = 1;
export const EOS = 2;
export const SP = 3;
const COMMA = 5;
const PERIOD = 6;
const QUESTION = 7;
const EXCLAMATION = 8;
const SEMICOLON = 9;
const COLON = 10;
const QUOTE = 11;
const APOSTROPHE = 12;
const CLOSE_PAREN = 14;
const DASH = 15;
const ELLIPSIS = 16;

const FINAL = new Set([PERIOD, QUESTION, EXCLAMATION, ELLIPSIS]);
const TRAILING = new Set([PERIOD, QUESTION, EXCLAMATION, ELLIPSIS, QUOTE, APOSTROPHE, CLOSE_PAREN]);
const CLAUSE = new Set([COMMA, SEMICOLON, COLON, DASH]);

export const MAX_TOKENS = 300;

export interface Piece {
  ids: number[];
  stress: number[];
}

function cutLong(ids: number[], stress: number[], out: Piece[]): void {
  let start = 0;
  while (ids.length - start > MAX_TOKENS) {
    const limit = start + MAX_TOKENS;
    let cut = -1;
    for (let i = limit - 1; i > start; i--) {
      if (CLAUSE.has(ids[i])) { cut = i + 1; break; }
    }
    if (cut < 0) {
      for (let i = limit - 1; i > start; i--) {
        if (ids[i] === SP) { cut = i; break; }
      }
    }
    if (cut < 0) cut = limit;
    out.push({ ids: ids.slice(start, cut), stress: stress.slice(start, cut) });
    start = ids[cut] === SP ? cut + 1 : cut;
  }
  if (start < ids.length) out.push({ ids: ids.slice(start), stress: stress.slice(start) });
}

/** Cut a token sequence (<bos> ... <eos>) into pieces, each again framed by <bos> and <eos>. */
export function splitTokens(ids: readonly number[], stress: readonly number[]): Piece[] {
  if (ids[0] !== BOS || ids[ids.length - 1] !== EOS) throw new Error('splitTokens: expected <bos> … <eos>');
  const inner = ids.slice(1, -1);
  const innerStress = stress.slice(1, -1);
  const raw: Piece[] = [];
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    if (!FINAL.has(inner[i])) continue;
    let end = i + 1;
    while (end < inner.length && TRAILING.has(inner[end])) end++;
    cutLong(inner.slice(start, end), innerStress.slice(start, end), raw);
    start = end;
    i = end - 1;
  }
  if (start < inner.length) cutLong(inner.slice(start), innerStress.slice(start), raw);
  const pieces: Piece[] = [];
  for (const p of raw) {
    // a piece of only punctuation has nothing to say: fold it into the previous one
    const speaks = p.ids.some((t) => t >= 17 || t === 4);
    if (!speaks && pieces.length) {
      const last = pieces[pieces.length - 1];
      last.ids.splice(last.ids.length - 1, 0, ...p.ids);
      last.stress.splice(last.stress.length - 1, 0, ...p.stress);
      continue;
    }
    pieces.push({ ids: [BOS, ...p.ids, EOS], stress: [0, ...p.stress, 0] });
  }
  if (pieces.length > 1 && !pieces[0].ids.some((t) => t >= 17 || t === 4)) {
    const first = pieces.shift()!;
    pieces[0].ids.splice(1, 0, ...first.ids.slice(1, -1));
    pieces[0].stress.splice(1, 0, ...first.stress.slice(1, -1));
  }
  return pieces;
}
