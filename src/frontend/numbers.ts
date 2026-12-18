// German number words, ported from dizione/normalize.py (cardinal, year_words,
// ordinal_stem, decimal_words). Integers are bigint because the original works
// with Python's unbounded int.

import { cpLength, PyUnicode } from './unicode.js';

const ONES = ['null', 'eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun',
  'zehn', 'elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn'];
const TENS = ['', '', 'zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig'];

const ORDINAL_IRREGULAR: ReadonlyMap<bigint, string> = new Map([
  [1n, 'erst'], [2n, 'zweit'], [3n, 'dritt'], [4n, 'viert'], [5n, 'fünft'], [6n, 'sechst'],
  [7n, 'siebt'], [8n, 'acht'], [9n, 'neunt'], [10n, 'zehnt'], [11n, 'elft'], [12n, 'zwölft'],
  [13n, 'dreizehnt'], [14n, 'vierzehnt'], [15n, 'fünfzehnt'], [16n, 'sechzehnt'],
  [17n, 'siebzehnt'], [18n, 'achtzehnt'], [19n, 'neunzehnt'],
]);

const MILLION = 1_000_000n;
const BILLION = 1_000_000_000n;
const TRILLION = 1_000_000_000_000n;

export function cardinal(n: bigint, feminine = false, beforeNoun = false): string {
  if (n < 0n) return 'minus ' + cardinal(-n, feminine, beforeNoun);
  if (n === 0n) return 'null';
  if (n === 1n) {
    if (feminine) return 'eine';
    if (beforeNoun) return 'ein';
    return 'eins';
  }
  if (n < 20n) return ONES[Number(n)];
  if (n < 100n) {
    const tens = Number(n / 10n);
    const ones = Number(n % 10n);
    if (ones === 0) return TENS[tens];
    const unit = ones === 1 ? 'ein' : ONES[ones];
    return `${unit}und${TENS[tens]}`;
  }
  if (n < 1000n) {
    const hundreds = n / 100n;
    const rem = n % 100n;
    const head = hundreds === 1n ? 'einhundert' : `${ONES[Number(hundreds)]}hundert`;
    if (rem === 0n) return head;
    return head + cardinal(rem, feminine, beforeNoun);
  }
  if (n < MILLION) {
    const thousands = n / 1000n;
    const rem = n % 1000n;
    const head = thousands === 1n ? 'eintausend' : `${cardinal(thousands, false, true)}tausend`;
    if (rem === 0n) return head;
    return head + cardinal(rem, feminine, beforeNoun);
  }
  if (n < BILLION) {
    const millions = n / MILLION;
    const rem = n % MILLION;
    const head = millions === 1n ? 'eine Million' : `${cardinal(millions, false, true)} Millionen`;
    if (rem === 0n) return head;
    return head + ' ' + cardinal(rem, feminine, beforeNoun);
  }
  if (n < TRILLION) {
    const billions = n / BILLION;
    const rem = n % BILLION;
    const head = billions === 1n ? 'eine Milliarde' : `${cardinal(billions, false, true)} Milliarden`;
    if (rem === 0n) return head;
    return head + ' ' + cardinal(rem, feminine, beforeNoun);
  }
  return Array.from(n.toString(), (d) => ONES[d.charCodeAt(0) - 48]).join(' ');
}

export function yearWords(n: bigint): string {
  if (n >= 1100n && n <= 1999n) {
    const century = n / 100n;
    const rem = n % 100n;
    const head = `${cardinal(century)}hundert`;
    return rem === 0n ? head : head + cardinal(rem);
  }
  return cardinal(n);
}

export function ordinalStem(n: bigint): string {
  const irregular = ORDINAL_IRREGULAR.get(n);
  if (irregular !== undefined) return irregular;
  if (n >= 20n && n < 100n) return cardinal(n) + 'st';
  if (n >= 100n) {
    const rem = n % 100n;
    if (rem === 0n) return cardinal(n) + 'st';
    return cardinal(n - rem) + ordinalStem(rem);
  }
  return cardinal(n) + 't';
}

export function ordinalWord(n: bigint, ending = 'e'): string {
  return ordinalStem(n) + ending;
}

export function decimalWords(uni: PyUnicode, intPart: string, fracPart: string): string {
  const lead = cardinal(uni.int(intPart), false, false);
  let tail: string;
  // startswith("0") tests the ASCII zero only, len counts code points
  if (cpLength(fracPart) <= 2 && !fracPart.startsWith('0')) {
    tail = cardinal(uni.int(fracPart));
  } else {
    tail = Array.from(fracPart, (d) => ONES[Number(uni.int(d))]).join(' ');
  }
  return `${lead} Komma ${tail}`;
}
