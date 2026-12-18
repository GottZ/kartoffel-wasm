// German text normalizer, ported from dizione/normalize.py: raw German text ->
// clauses of spoken tokens and punctuation. Patterns are the original Python
// patterns, translated by pyre.ts; the order of the substitutions is the original's.

import { cardinal, decimalWords, ordinalWord, yearWords } from './numbers.js';
import { CategorySets, compilePy, pyEscape, PyMatch, pySub } from './pyre.js';
import { PUNCTUATION, pySplit } from './symbols.js';
import { cpLength, PythonError, pyRepr, PyUnicode, RangeSet } from './unicode.js';

export type TokenKind = 'word' | 'spell';
export type Token = readonly [TokenKind, string];
export type Clause = { punct: true; value: string } | { punct: false; tokens: Token[] };

export interface NormalizerTables {
  abbreviations: [string, string, string][];
  units: [string, string, string][];
  exactUnits: [string, string, string][];
  endings: [string, string][];
  chat: [string, string][];
}

const QUOTES: Record<string, string> = {
  '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u201b': "'", '`': "'", '\u00b4': "'",
  '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u201f': '"', '\u00ab': '"', '\u00bb': '"',
  '\u2013': '\u2014', '\u2015': '\u2014', '[': '(', '{': '(', ']': ')', '}': ')',
  '\u00a0': ' ', '\u202f': ' ', '\u2009': ' ', '\u00ad': '',
};
const QUOTES_RE = new RegExp(`[${Object.keys(QUOTES).map((c) => `\\u{${c.codePointAt(0)!.toString(16)}}`).join('')}]`, 'gu');

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const MONTH_MAP = new Map<string, string>(MONTHS.map((m) => [m.toLowerCase(), m]));
for (const [k, v] of [['jan', 'Januar'], ['feb', 'Februar'], ['mär', 'März'], ['apr', 'April'],
  ['jun', 'Juni'], ['jul', 'Juli'], ['aug', 'August'], ['sep', 'September'],
  ['sept', 'September'], ['okt', 'Oktober'], ['nov', 'November'], ['dez', 'Dezember']] as const) {
  MONTH_MAP.set(k, v);
}
const byLengthDesc = (items: string[]): string[] =>
  items.map((s, i) => [s, i] as const).sort((a, b) => cpLength(b[0]) - cpLength(a[0]) || a[1] - b[1]).map((x) => x[0]);
const MONTH_RE = byLengthDesc([...MONTH_MAP.keys()]).join('|');

const DATIVE_PREP = new Set(['am', 'zum', 'vom', 'im', 'beim', 'seit', 'ab', 'den', 'dem', 'des', 'einem', 'einen', 'eines']);
const WEAK_ART = new Set(['der', 'die', 'das', 'eine', 'dieser', 'diese', 'dieses', 'jeder', 'jede', 'jedes', 'mein', 'meine', 'sein', 'seine', 'ihr', 'ihre']);

const MULTI_ABBR: [string, string][] = [
  [String.raw`\bz\.\s*B\.`, 'zum Beispiel'],
  [String.raw`\bd\.\s*h\.`, 'das heißt'],
  [String.raw`\bu\.\s*a\.`, 'unter anderem'],
  [String.raw`\bu\.\s*U\.`, 'unter Umständen'],
  [String.raw`\bu\.\s*v\.\s*m\.`, 'und vieles mehr'],
  [String.raw`\bi\.\s*d\.\s*R\.`, 'in der Regel'],
  [String.raw`\bm\.\s*E\.`, 'meines Erachtens'],
  [String.raw`\bo\.\s*ä\.`, 'oder ähnlich'],
  [String.raw`\bv\.\s*Chr\.`, 'vor Christus'],
  [String.raw`\bn\.\s*Chr\.`, 'nach Christus'],
  [String.raw`\bChr\.`, 'Christus'],
  [String.raw`\bCo\.`, 'Co'],
];

const CURRENCY = new Map<string, [string, string, string, string]>([
  ['€', ['Euro', 'Euro', 'Cent', 'Cent']],
  ['EUR', ['Euro', 'Euro', 'Cent', 'Cent']],
  ['$', ['Dollar', 'Dollar', 'Cent', 'Cent']],
  ['USD', ['Dollar', 'Dollar', 'Cent', 'Cent']],
  ['£', ['Pfund', 'Pfund', 'Pence', 'Pence']],
  ['GBP', ['Pfund', 'Pfund', 'Pence', 'Pence']],
  ['CHF', ['Schweizer Franken', 'Schweizer Franken', 'Rappen', 'Rappen']],
  ['¥', ['Yen', 'Yen', '', '']],
  ['JPY', ['Yen', 'Yen', '', '']],
]);

const INITIALISMS = new Set([
  'ARD', 'ZDF', 'NDR', 'WDR', 'SWR', 'MDR', 'BR', 'HR', 'RBB', 'SR', 'ORF', 'SRF',
  'SPD', 'CDU', 'CSU', 'FDP', 'AFD', 'BSW', 'EU', 'USA', 'UN', 'UNO', 'WHO', 'EZB', 'IWF',
  'BKA', 'BND', 'LKA', 'BGH', 'BGB', 'STGB', 'DSGVO', 'GMBH', 'AG', 'KG', 'OHG', 'UG',
  'PKW', 'LKW', 'ICE', 'DB', 'ADAC', 'TÜV', 'DEKRA', 'IHK', 'DAX', 'BIP', 'MWST',
  'KI', 'AI', 'IT', 'PC', 'CPU', 'GPU', 'RAM', 'SSD', 'HDD', 'USB', 'HDMI', 'PDF',
  'URL', 'HTTP', 'HTTPS', 'HTML', 'CSS', 'API', 'SDK', 'CLI', 'LLM', 'NLP', 'TTS', 'ASR',
  'GPS', 'SMS', 'MMS', 'PIN', 'TAN', 'IBAN', 'BIC', 'NFC', 'QR', 'LED', 'LCD', 'OLED',
  'TV', 'HD', 'UHD', 'DVD', 'CD', 'LP', 'DJ', 'VIP', 'FAQ', 'DIY', 'DNA', 'RNA', 'HIV',
  'CO2', 'H2O', 'SCP', 'RPG', 'FPS', 'NPC', 'PVP', 'CEO', 'CTO', 'CFO', 'COO', 'PR', 'HR',
  'NRW', 'DDR', 'BRD', 'NS', 'SS', 'SA', 'RAF', 'CIA', 'FBI', 'NSA', 'NASA', 'ESA',
]);

const SYMBOL_WORDS: [string, string][] = [
  ['&', 'und'], ['+', 'plus'], ['=', 'gleich'], ['%', 'Prozent'], ['×', 'mal'],
  ['÷', 'geteilt durch'], ['±', 'plus minus'], ['©', 'Copyright'], ['§', 'Paragraph'],
  ['°', 'Grad'], ['≥', 'größer gleich'], ['≤', 'kleiner gleich'], ['≠', 'ungleich'],
  ['≈', 'ungefähr'], ['∞', 'unendlich'], ['€', 'Euro'], ['$', 'Dollar'], ['£', 'Pfund'], ['@', 'ät'],
];

const PATTERN_CACHE = 16;

type Patterns = { multiAbbr: [RegExp, string][] } & Record<
  'tags' | 'ellipsis' | 'dashes' | 'spacedHyphen' | 'scheme' | 'www' | 'domain' | 'numericDate' | 'namedDate' |
  'timeUhr' | 'time' | 'currencyAfter' | 'currencyBefore' | 'half' | 'third' | 'twoThirds' | 'quarter' |
  'threeQuarters' | 'percent' | 'unit' | 'abbr' | 'range' | 'ordinal' | 'year' | 'thousands' | 'decimal' |
  'integer' | 'spaces', RegExp>;

const FEMININE_UNITS = new Set(['Minute', 'Stunde', 'Sekunde', 'Millisekunde', 'Kilowattstunde']);
const PUNCT_SET = new Set(PUNCTUATION);
const APOSTROPHE = 0x27;
const HYPHEN = 0x2d;

/** [A-Za-zÄÖÜäöüß] */
function isGermanLetter(cp: number): boolean {
  return (cp >= 0x61 && cp <= 0x7a) || (cp >= 0x41 && cp <= 0x5a) ||
    cp === 0xe4 || cp === 0xf6 || cp === 0xfc || cp === 0xc4 || cp === 0xd6 || cp === 0xdc || cp === 0xdf;
}

/** str.lower() on the strings that reach it: ASCII, äöüÄÖÜß and Python's case variants of them. */
const pyLower = (s: string): string => s.toLowerCase();
const pyUpper = (s: string): string => s.toUpperCase();

export class Normalizer {
  private readonly abbreviations: Map<string, [string, string]>;
  private readonly units: Map<string, [string, string]>;
  private readonly exactUnits: Map<string, [string, string]>;
  private readonly endings: Map<string, string>;
  private readonly chat: Map<string, string>;
  private readonly endingsRe: string;
  private readonly unitsRe: string;
  private readonly latin1Word: RangeSet;
  private readonly latin1Digit: RangeSet;
  private readonly cache = new Map<string, Patterns>();

  constructor(private readonly isWord: (word: string) => boolean, tables: NormalizerTables, private readonly uni: PyUnicode) {
    this.abbreviations = new Map();
    for (const [abbr, when, expansion] of tables.abbreviations) this.abbreviations.set(abbr, [when, expansion]);
    this.units = new Map();
    for (const [unit, sg, pl] of tables.units) this.units.set(unit, [sg, pl]);
    this.exactUnits = new Map();
    for (const [unit, sg, pl] of tables.exactUnits) this.exactUnits.set(unit, [sg, pl]);
    this.endings = new Map(tables.endings);
    this.chat = new Map(tables.chat);

    this.endingsRe = byLengthDesc([...this.endings.keys()]).map(pyEscape).join('|');
    // sorted(set(units) | set(exact_units), key=len, reverse=True): the order among
    // units of equal length does not matter, no two of them match the same text
    this.unitsRe = byLengthDesc([...new Set([...this.units.keys(), ...this.exactUnits.keys()])]).map(pyEscape).join('|');
    this.latin1Word = uni.word.restrict(0x100, []);
    this.latin1Digit = uni.decimal.restrict(0x100, []);
  }

  /**
   * The patterns for one text. Python's \w and \d hold some 140 000 code points in
   * 750 ranges, which makes every \b a large expression that is slow to compile. A
   * pattern only ever meets characters of the text it runs on: the text after NFC and
   * the quote translation, and what the substitutions insert (Latin-1 letters and
   * digits, spaces, "—", "…", and U+0307 from lower-casing "İ", which is no word
   * character). So \w and \d are narrowed to their Latin-1 part plus the word
   * characters above U+00FF that occur in the text; on that text they match exactly
   * what Python's sets match. Compiled sets are cached by those extra characters.
   */
  private patterns(text: string): Patterns {
    const extra = new Set<number>();
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (cp > 0xff && this.uni.word.has(cp)) extra.add(cp);
    }
    const sorted = [...extra].sort((a, b) => a - b);
    const key = sorted.join(',');
    let patterns = this.cache.get(key);
    if (patterns) {
      this.cache.delete(key);
      this.cache.set(key, patterns);
      return patterns;
    }
    const sets: CategorySets = {
      word: sorted.length ? this.uni.word.restrict(0x100, sorted) : this.latin1Word,
      digit: sorted.length ? this.uni.decimal.restrict(0x100, sorted) : this.latin1Digit,
      space: this.uni.space,
    };
    patterns = this.compile(sets);
    if (this.cache.size >= PATTERN_CACHE) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, patterns);
    return patterns;
  }

  private compile(sets: CategorySets): Patterns {
    const py = (pattern: string, ignoreCase = false) => compilePy(pattern, this.uni, ignoreCase, sets);
    const num = String.raw`\d{1,3}(?:\.\d{3})+|\d+`;
    return {
      multiAbbr: MULTI_ABBR.map(([p, r]) => [py(p, true), r]),
      tags: py(String.raw`<[^>]{1,40}>`),
      ellipsis: py(String.raw`\.{3,}`),
      dashes: py(String.raw`\s*[-—]{2,}\s*`),
      spacedHyphen: py(String.raw`\s+-\s+`),
      scheme: py(String.raw`https?://(?:www\.)?`, true),
      www: py(String.raw`\bwww\.`, true),
      domain: py(String.raw`\b([A-Za-zÄÖÜäöüß0-9_-]+)\.(` + this.endingsRe + String.raw`)\b`, true),
      numericDate: py(String.raw`(?P<pre>\b(?:am|zum|vom|im|seit|ab|den|dem)\s+)?(?P<day>[1-3]?\d)\.(?P<mon>[01]?\d)\.(?P<year>\d{4})\b`, true),
      namedDate: py(String.raw`(?P<pre>\b(?:am|zum|vom|im|seit|ab|den|dem|der|die|das)\s+)?(?P<day>[1-3]?\d)\.\s*(?P<mon>` + MONTH_RE + String.raw`)\.?(?:\s+(?P<year>(?:1\d|20)\d{2}))?\b`, true),
      timeUhr: py(String.raw`\b(?P<h>[0-2]?\d)[:.](?P<m>[0-5]\d)\s*Uhr\b`),
      time: py(String.raw`\b(?P<h>[0-2]?\d):(?P<m>[0-5]\d)\b`),
      currencyAfter: py(String.raw`(?P<num>` + num + String.raw`)(?:,(?P<cents>\d{1,2}))?\s*(?P<cur>€|\$|£|¥|\b(?:EUR|USD|GBP|CHF|JPY)\b)`),
      currencyBefore: py(String.raw`(?P<cur>€|\$|£|¥)\s*(?P<num>` + num + String.raw`)(?:,(?P<cents>\d{1,2}))?\b`),
      half: py(String.raw`(?<!\d)1/2(?!\d)`),
      third: py(String.raw`(?<!\d)1/3(?!\d)`),
      twoThirds: py(String.raw`(?<!\d)2/3(?!\d)`),
      quarter: py(String.raw`(?<!\d)1/4(?!\d)`),
      threeQuarters: py(String.raw`(?<!\d)3/4(?!\d)`),
      percent: py(String.raw`(?P<neg>-)?(?P<num>` + num + String.raw`)(?:,(?P<frac>\d+))?\s*%`),
      unit: py(String.raw`(?P<neg>-)?(?P<num>` + num + String.raw`)(?:,(?P<frac>\d+))?\s*(?P<unit>` + this.unitsRe + String.raw`)(?![A-Za-zÄÖÜäöüß0-9/])`, true),
      abbr: py(String.raw`\b([A-Za-zÄÖÜäöüß]{2,5})\.(?=\s+[A-Za-zÄÖÜäöüß0-9]|\s*[,;:!?\)]|$)`),
      range: py(String.raw`\b(?P<a>\d{1,4})\s*[-—]\s*(?P<b>\d{1,4})\b`),
      ordinal: py(String.raw`(?P<pre>\b(?:am|zum|vom|im|seit|ab|den|dem|des|der|die|das|einem|einen|eine|ein)\s+)?(?P<num>\d{1,3})\.(?=\s+[A-Za-zÄÖÜäöüß])`, true),
      year: py(String.raw`\b(?P<pre>Jahr|Jahre|Jahren|seit|bis|ab|um|zwischen|nach|vor|Ende|Anfang|Mitte)\s+(?P<year>(?:1[1-9]|20)\d{2})\b`, true),
      thousands: py(String.raw`\b\d{1,3}(?:\.\d{3})+\b`),
      decimal: py(String.raw`(?P<neg>-)?(?P<int>\d+),(?P<frac>\d+)\b`),
      integer: py(String.raw`(?<!\w)(?P<neg>-)?(?P<num>\d+)\b`),
      spaces: py(String.raw`\s+`),
    };
  }

  normalize(input: string): string {
    const uni = this.uni;
    const g = (m: PyMatch, key: string | number): string => m.group(key)!;
    let text = uni.nfc(input).replace(QUOTES_RE, (c) => QUOTES[c]);
    const R = this.patterns(text);
    text = pySub(R.tags, text, ' ');
    text = pySub(R.ellipsis, text, '…');
    text = pySub(R.dashes, text, ' — ');
    text = pySub(R.spacedHyphen, text, ' — ');

    for (const [re, repl] of R.multiAbbr) text = pySub(re, text, repl);

    text = pySub(R.scheme, text, '');
    text = pySub(R.www, text, 'w w w punkt ');
    text = pySub(R.domain, text, (m) => this.replaceDomain(m));

    text = pySub(R.numericDate, text, (m) => this.replaceNumericDate(m));
    text = pySub(R.namedDate, text, (m) => this.replaceNamedDate(m));

    text = pySub(R.timeUhr, text, (m) => this.replaceTime(m));
    text = pySub(R.time, text, (m) => this.replaceTime(m));

    text = pySub(R.currencyAfter, text, (m) => this.replaceCurrency(m));
    text = pySub(R.currencyBefore, text, (m) => this.replaceCurrency(m));

    text = pySub(R.half, text, 'ein halb');
    text = pySub(R.third, text, 'ein drittel');
    text = pySub(R.twoThirds, text, 'zwei drittel');
    text = pySub(R.quarter, text, 'ein viertel');
    text = pySub(R.threeQuarters, text, 'drei viertel');

    text = pySub(R.percent, text, (m) => this.replacePercent(m));
    text = pySub(R.unit, text, (m) => this.replaceUnit(m));
    text = pySub(R.abbr, text, (m) => this.replaceAbbr(m));

    text = pySub(R.range, text, (m) =>
      `${this.speakNumberOrYear(uni.int(g(m, 'a')))} bis ${this.speakNumberOrYear(uni.int(g(m, 'b')))}`);
    text = pySub(R.ordinal, text, (m) => this.replaceOrdinal(m));
    text = pySub(R.year, text, (m) => `${g(m, 'pre')} ${yearWords(uni.int(g(m, 'year')))}`);
    text = pySub(R.thousands, text, (m) => cardinal(this.cleanInt(g(m, 0))));
    text = pySub(R.decimal, text, (m) =>
      (m.group('neg') ? 'minus ' : '') + decimalWords(uni, g(m, 'int'), g(m, 'frac')));
    text = pySub(R.integer, text, (m) =>
      (m.group('neg') ? 'minus ' : '') + this.speakStandaloneInt(uni.int(g(m, 'num'))));

    for (const [sym, word] of SYMBOL_WORDS) {
      if (text.includes(sym)) text = text.split(sym).join(` ${word} `);
    }
    return uni.strip(pySub(R.spaces, text, ' '));
  }

  private cleanInt(text: string): bigint {
    return this.uni.int(text.split('.').join(''));
  }

  private speakNumberOrYear(n: bigint): string {
    return n >= 1900n && n <= 2099n ? yearWords(n) : cardinal(n);
  }

  private speakStandaloneInt(n: bigint): string {
    return n >= 1900n && n <= 1999n ? yearWords(n) : cardinal(n);
  }

  private replaceDomain(m: PyMatch): string {
    const host = m.group(1)!;
    const ext = pyLower(m.group(2)!);
    const mode = this.endings.get(ext) ?? 'letters';
    const spoken = mode === 'letters' ? Array.from(pyUpper(ext)).join(' ') : ext;
    return `${host} punkt ${spoken}`;
  }

  private replaceNumericDate(m: PyMatch): string {
    const pre = m.group('pre') || '';
    const day = this.uni.int(m.group('day')!);
    const mon = this.uni.int(m.group('mon')!);
    const year = this.uni.int(m.group('year')!);
    if (!(day >= 1n && day <= 31n && mon >= 1n && mon <= 12n)) return m.group(0)!;
    const ending = DATIVE_PREP.has(pyLower(this.uni.strip(pre))) ? 'en' : 'er';
    return `${pre}${ordinalWord(day, ending)} ${MONTHS[Number(mon) - 1]} ${yearWords(year)}`;
  }

  private replaceNamedDate(m: PyMatch): string {
    const pre = m.group('pre') || '';
    const day = this.uni.int(m.group('day')!);
    if (!(day >= 1n && day <= 31n)) return m.group(0)!;
    const key = pyLower(m.group('mon')!);
    const mon = MONTH_MAP.get(key);
    if (mon === undefined) throw new PythonError('KeyError', pyRepr(key));
    const year = m.group('year');
    const preLow = pyLower(this.uni.strip(pre));
    const ending = DATIVE_PREP.has(preLow) ? 'en' : WEAK_ART.has(preLow) ? 'e' : 'er';
    const tail = year ? ` ${yearWords(this.uni.int(year))}` : '';
    return `${pre}${ordinalWord(day, ending)} ${mon}${tail}`;
  }

  private replaceTime(m: PyMatch): string {
    const h = this.uni.int(m.group('h')!);
    const mins = this.uni.int(m.group('m')!);
    if (h > 24n || mins > 59n) return m.group(0)!;
    const hWord = h === 1n ? 'ein' : cardinal(h);
    if (mins === 0n) return `${hWord} Uhr`;
    return `${hWord} Uhr ${cardinal(mins)}`;
  }

  private replaceCurrency(m: PyMatch): string {
    const cur = m.group('cur')!;
    const info = CURRENCY.get(cur) || CURRENCY.get(pyUpper(cur));
    if (!info) return m.group(0)!;
    const [sg, pl] = info;
    const num = this.cleanInt(m.group('num')!);
    const cents = m.group('cents');
    const main = `${cardinal(num, false, true)} ${num === 1n ? sg : pl}`;
    if (cents !== null) {
      const value = cpLength(cents) === 1 ? this.uni.int(cents + '0') : this.uni.int(cents);
      if (value > 0n) return `${main} ${cardinal(value)}`;
    }
    return main;
  }

  private replacePercent(m: PyMatch): string {
    const neg = m.group('neg') ? 'minus ' : '';
    const numStr = m.group('num')!;
    const frac = m.group('frac');
    if (frac !== null) return `${neg}${decimalWords(this.uni, numStr.split('.').join(''), frac)} Prozent`;
    return `${neg}${cardinal(this.cleanInt(numStr), false, true)} Prozent`;
  }

  private replaceUnit(m: PyMatch): string {
    const rawUnit = m.group('unit')!;
    let entry = this.exactUnits.get(rawUnit);
    if (entry === undefined) entry = this.units.get(pyLower(rawUnit));
    if (entry === undefined) return m.group(0)!;
    const [sg, pl] = entry;
    const neg = m.group('neg') ? 'minus ' : '';
    const numStr = m.group('num')!;
    const frac = m.group('frac');
    if (frac !== null) return `${neg}${decimalWords(this.uni, numStr.split('.').join(''), frac)} ${pl}`;
    const value = this.cleanInt(numStr);
    const feminine = FEMININE_UNITS.has(sg);
    return `${neg}${cardinal(value, feminine, true)} ${value === 1n ? sg : pl}`;
  }

  private replaceAbbr(m: PyMatch): string {
    const entry = this.abbreviations.get(pyLower(m.group(1)!));
    if (!entry) return m.group(0)!;
    return entry[1];
  }

  private replaceOrdinal(m: PyMatch): string {
    const pre = m.group('pre') || '';
    const num = this.uni.int(m.group('num')!);
    if (num === 0n || num > 999n) return m.group(0)!;
    const preLow = pyLower(this.uni.strip(pre));
    const ending = DATIVE_PREP.has(preLow) ? 'en' : WEAK_ART.has(preLow) ? 'e' : 'er';
    return `${pre}${ordinalWord(num, ending)}`;
  }

  /** Normalizer.clauses: punctuation marks and runs of (kind, token). */
  clauses(input: string): Clause[] {
    const text = Array.from(this.normalize(input), (c) => c.codePointAt(0)!);
    const out: Clause[] = [];
    let tokens: Token[] = [];
    const n = text.length;
    let i = 0;
    while (i < n) {
      const cp = text[i];
      if (this.uni.isSpace(cp)) {
        i++;
        continue;
      }
      const ch = String.fromCodePoint(cp);
      if (PUNCT_SET.has(ch)) {
        // keep an apostrophe between letters, as in "geht's"
        if (!(cp === APOSTROPHE && i > 0 && i + 1 < n && this.uni.isAlpha(text[i - 1]) && this.uni.isAlpha(text[i + 1]))) {
          if (tokens.length) {
            out.push({ punct: false, tokens });
            tokens = [];
          }
          out.push({ punct: true, value: ch });
          i++;
          continue;
        }
      }
      const end = matchGermanWord(text, i);
      if (end > i) {
        tokens.push(...this.classify(String.fromCodePoint(...text.slice(i, end))));
        i = end;
        continue;
      }
      i++;
    }
    if (tokens.length) out.push({ punct: false, tokens });
    return out;
  }

  classify(rawWord: string): Token[] {
    if (rawWord.includes('-')) {
      const low = pyLower(rawWord);
      if (this.isWord(low)) return [['word', low]];
      const out: Token[] = [];
      for (const part of rawWord.split('-')) {
        if (part) out.push(...this.classify(part));
      }
      return out;
    }
    const low = pyLower(rawWord);
    const chat = this.chat.get(low);
    if (chat !== undefined) {
      if (chat.startsWith('*')) return [['spell', pyLower(chat.slice(1))]];
      return pySplit(chat, (cp) => this.uni.isSpace(cp)).map((w) => ['word', pyLower(w)] as Token);
    }
    // rawWord is [A-Za-zÄÖÜäöüß]+ with inner apostrophes here
    if (isUpperWord(rawWord) && rawWord.length >= 2) {
      if (INITIALISMS.has(rawWord)) return [['spell', low]];
      if (rawWord.length <= 5 && !this.isWord(low)) return [['spell', low]];
    }
    if (rawWord.length === 1 && isGermanLetter(rawWord.charCodeAt(0))) return [['spell', low]];
    if (rawWord.length >= 2 && rawWord.length <= 4 && !/[aeiouyäöü]/.test(low) && !this.isWord(low)) return [['spell', low]];
    return [['word', rawWord]];
  }
}

/** _DE_WORD.match(text, i): [A-Za-zÄÖÜäöüß]+(?:['-][A-Za-zÄÖÜäöüß]+)* ; returns the end or i. */
function matchGermanWord(text: number[], i: number): number {
  let j = i;
  while (j < text.length && isGermanLetter(text[j])) j++;
  if (j === i) return i;
  while (j + 1 < text.length && (text[j] === APOSTROPHE || text[j] === HYPHEN) && isGermanLetter(text[j + 1])) {
    j++;
    while (j < text.length && isGermanLetter(text[j])) j++;
  }
  return j;
}

/** str.isupper() for [A-Za-zÄÖÜäöüß'] strings: a cased letter and no lower-case one. */
function isUpperWord(word: string): boolean {
  let upper = false;
  for (let i = 0; i < word.length; i++) {
    const c = word.charCodeAt(i);
    if ((c >= 0x61 && c <= 0x7a) || c === 0xe4 || c === 0xf6 || c === 0xfc || c === 0xdf) return false;
    if ((c >= 0x41 && c <= 0x5a) || c === 0xc4 || c === 0xd6 || c === 0xdc) upper = true;
  }
  return upper;
}
