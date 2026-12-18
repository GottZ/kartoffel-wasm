// German word formation, ported from dizione/morphology.py: suffixes on known stems
// and compound splitting with linking elements (Fugenlaute).

import { isVowel, Phone, phoneIndex, phoneIndexOf, SCHWA, stressOf, VOCALIC_R } from './symbols.js';

export type Lookup = (word: string) => Phone[] | null;

const P = (...phones: string[]): Phone[] => phones.map((p) => {
  const index = phoneIndexOf(p);
  if (index === undefined) throw new Error(`unknown phone ${p}`);
  return index;
});

const SUFFIXES: [string, Phone[]][] = [
  ['schaften', P('ʃ', 'a', 'f', 't', 'ə', 'n')],
  ['schaft', P('ʃ', 'a', 'f', 't')],
  ['keiten', P('k', 'aɪ', 't', 'ə', 'n')],
  ['heiten', P('h', 'aɪ', 't', 'ə', 'n')],
  ['ungen', P('ʊ', 'ŋ', 'ə', 'n')],
  ['innen', P('ɪ', 'n', 'ə', 'n')],
  ['liche', P('l', 'ɪ', 'ç', 'ə')],
  ['lichen', P('l', 'ɪ', 'ç', 'ə', 'n')],
  ['licher', P('l', 'ɪ', 'ç', 'ɐ')],
  ['liches', P('l', 'ɪ', 'ç', 'ə', 's')],
  ['lichem', P('l', 'ɪ', 'ç', 'ə', 'm')],
  ['ische', P('ɪ', 'ʃ', 'ə')],
  ['ischen', P('ɪ', 'ʃ', 'ə', 'n')],
  ['ischer', P('ɪ', 'ʃ', 'ɐ')],
  ['isches', P('ɪ', 'ʃ', 'ə', 's')],
  ['keit', P('k', 'aɪ', 't')],
  ['heit', P('h', 'aɪ', 't')],
  ['lich', P('l', 'ɪ', 'ç')],
  ['isch', P('ɪ', 'ʃ')],
  ['chen', P('ç', 'ə', 'n')],
  ['lein', P('l', 'aɪ', 'n')],
  ['bare', P('b', 'aː', 'ʁ', 'ə')],
  ['baren', P('b', 'aː', 'ʁ', 'ə', 'n')],
  ['bar', P('b', 'aː', 'ɐ')],
  ['ung', P('ʊ', 'ŋ')],
  ['ige', P('ɪ', 'ɡ', 'ə')],
  ['igen', P('ɪ', 'ɡ', 'ə', 'n')],
  ['iger', P('ɪ', 'ɡ', 'ɐ')],
  ['iges', P('ɪ', 'ɡ', 'ə', 's')],
  ['ig', P('ɪ', 'ç')],
  ['in', P('ɪ', 'n')],
  ['ern', P('ɐ', 'n')],
  ['en', P('ə', 'n')],
  ['er', P('ɐ')],
  ['es', P('ə', 's')],
  ['em', P('ə', 'm')],
  ['te', P('t', 'ə')],
  ['ten', P('t', 'ə', 'n')],
  ['st', P('s', 't')],
  ['e', P('ə')],
  ['n', P('n')],
  ['s', P('s')],
  ['t', P('t')],
];

const FUGEN: [string, Phone[]][] = [
  ['', []],
  ['s', P('s')],
  ['es', P('ə', 's')],
  ['n', P('n')],
  ['en', P('ə', 'n')],
  ['er', P('ɐ')],
  ['e', P('ə')],
];

const [PH_P, PH_B, PH_T, PH_D, PH_K, PH_G, PH_S, PH_Z] = P('p', 'b', 't', 'd', 'k', 'ɡ', 's', 'z');

function demote(phones: Phone[]): Phone[] {
  return phones.map((c) => (stressOf(c) === 1 ? phoneIndex(c) | (2 << 6) : c));
}

function ensurePrimary(phones: Phone[]): Phone[] {
  if (phones.some((c) => stressOf(c) === 1)) return phones.slice();
  const out = phones.slice();
  for (let i = 0; i < out.length; i++) {
    const p = phoneIndex(out[i]);
    if (isVowel(out[i]) && p !== SCHWA && p !== VOCALIC_R) {
      out[i] = p | (1 << 6);
      return out;
    }
  }
  return out;
}

function joinSeam(left: Phone[], right: Phone[]): Phone[] {
  if (!left.length || !right.length) return [...left, ...right];
  const l = left.slice();
  if (phoneIndex(l[l.length - 1]) === phoneIndex(right[0]) && !isVowel(l[l.length - 1])) l.pop();
  return [...l, ...right];
}

export function derive(word: string, lookup: Lookup, compoundLookup: Lookup | null): Phone[] | null {
  if (word.length < 4) return null;
  if (compoundLookup && word.length >= 7) {
    const res = splitCompound(word, compoundLookup, 0);
    if (res !== null) return res;
  }
  for (const [suffix, phones] of SUFFIXES) {
    if (word.length > suffix.length + 2 && word.endsWith(suffix)) {
      const stem = word.slice(0, word.length - suffix.length);
      let base = lookup(stem);
      if (base === null && (suffix === 's' || suffix === 'n' || suffix === 't' || suffix === 'st')) continue;
      if (base === null && !stem.endsWith('e')) {
        base = lookup(stem + 'e');
        if (base !== null && phoneIndex(base[base.length - 1]) === SCHWA) base = base.slice(0, -1);
      }
      if (base !== null) {
        // re-voice a final obstruent before a vowel-initial suffix (Tag -> Tage)
        if (phones.length && isVowel(phones[0]) && base.length >= 1) {
          const last = phoneIndex(base[base.length - 1]);
          if (last === PH_P && stem.endsWith('b')) base = [...base.slice(0, -1), PH_B];
          else if (last === PH_T && stem.endsWith('d')) base = [...base.slice(0, -1), PH_D];
          else if (last === PH_K && stem.endsWith('g')) base = [...base.slice(0, -1), PH_G];
          else if (last === PH_S && stem.endsWith('s') && !stem.endsWith('ss')) base = [...base.slice(0, -1), PH_Z];
        }
        return joinSeam(base, phones);
      }
    }
  }
  if (compoundLookup && word.length >= 6) {
    const res = splitCompound(word, compoundLookup, 0);
    if (res !== null) return res;
  }
  return null;
}

function splitCompound(word: string, lookup: Lookup, depth: number): Phone[] | null {
  if (depth > 2 || word.length < 6) return null;
  let bestScore: [number, number, number] | null = null;
  let best: Phone[] | null = null;
  for (let cut = 3; cut < word.length - 2; cut++) {
    const leftRaw = word.slice(0, cut);
    const rightRaw = word.slice(cut);
    for (const [fuge, fugePhones] of FUGEN) {
      if (fuge && !rightRaw.startsWith(fuge)) continue;
      const head = rightRaw.slice(fuge.length);
      if (head.length < 3) continue;
      const leftP = lookup(leftRaw);
      if (leftP === null) continue;
      let rightP = lookup(head);
      if (rightP === null && depth < 1 && head.length >= 7) rightP = splitCompound(head, lookup, depth + 1);
      if (rightP === null) continue;
      // prefer no linking element, then balanced and longer heads
      const score: [number, number, number] = [fuge.length === 0 ? 1 : 0, Math.min(leftRaw.length, head.length), head.length];
      if (bestScore === null || greater(score, bestScore)) {
        const leftStressed = ensurePrimary(leftP);
        const rightDemoted = demote(rightP);
        best = fugePhones.length
          ? joinSeam(joinSeam(leftStressed, fugePhones), rightDemoted)
          : joinSeam(leftStressed, rightDemoted);
        bestScore = score;
      }
    }
  }
  return best;
}

function greater(a: [number, number, number], b: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
