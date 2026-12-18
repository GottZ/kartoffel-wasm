// Text front end of Kartoffel-TinyVoca-v0.6: German text -> token ids and stress,
// a port of tiny_voca.text.phonemize with the "own" front end (dizione.Phonemizer
// .pieces + tiny_voca.text.tokenize). Runs in a Web Worker and in Node; no DOM.

import { G2P, Precision } from './g2p.js';
import { Lexicon } from './lexicon.js';
import { derive } from './morphology.js';
import { Normalizer, NormalizerTables } from './normalize.js';
import { BOS_ID, EOS_ID, fromText, isVowel, Phone, PHONE_BASE, phoneIndex, PHONES, SP_ID, SYMBOLS } from './symbols.js';
import { PyUnicode, UnicodeTables } from './unicode.js';

export { SYMBOLS } from './symbols.js';
export { PythonError } from './unicode.js';
export type { Precision } from './g2p.js';

export interface Phonemized {
  ids: number[];
  stress: number[];
  symbols: string[];
  unknown: string[];
}

export class FrontendError extends Error {
  constructor(readonly kind: 'empty' | 'nothing', message: string) {
    super(message);
    this.name = 'FrontendError';
  }
}

export interface FrontendFiles {
  lexicon: Uint8Array;
  g2p: Uint8Array;
  /** parsed tables.json */
  tables: unknown;
}

export interface FrontendOptions {
  /** G2P arithmetic, see g2p.ts; the default is the measured best. */
  precision?: Precision;
}

interface Tables extends NormalizerTables {
  format: number;
  symbols: string[];
  functionWords: [string, string, string, string | null][];
  exceptions: [string, string][];
  letters: [string, string][];
  caseLexicon: [string, string][];
  g2pLetters: string;
  unicode: UnicodeTables;
}

interface FunctionWord {
  cls: string;
  form: Phone[];
  final: Phone[] | null;
}

/** dizione.sentence.Unit */
interface Unit {
  phones: Phone[];
  stressClass: string;
  finalPhones: Phone[] | null;
  keepStress: boolean;
}

type Piece = { punct: true; value: string } | { punct: false; words: Phone[][] };

const CACHE_LIMIT = 100_000;

/** convert.settle_stress: stress only on vowels, one primary (later ones become secondary). */
function settleStress(phones: Phone[]): Phone[] {
  let primary = false;
  return phones.map((c) => {
    if (!isVowel(c)) return phoneIndex(c);
    if (c >> 6 === 1) {
      if (primary) return phoneIndex(c) | (2 << 6);
      primary = true;
    }
    return c;
  });
}

export class Frontend {
  private readonly uni: PyUnicode;
  private readonly lexicon: Lexicon;
  private readonly model: G2P;
  private readonly normalizer: Normalizer;
  private readonly functions = new Map<string, FunctionWord>();
  private readonly exceptions = new Map<string, Phone[]>();
  private readonly letters = new Map<string, Phone[]>();
  private readonly caseLexicon = new Map<string, Phone[]>();
  private readonly cache = new Map<string, Phone[]>();

  private constructor(files: FrontendFiles, options: FrontendOptions) {
    const t = files.tables as Tables;
    if (!t || t.format !== 1) throw new Error('tables.json: unknown format');
    if (t.symbols.length !== SYMBOLS.length || t.symbols.some((s, i) => s !== SYMBOLS[i])) {
      throw new Error('tables.json: symbol inventory differs from the model');
    }
    this.uni = new PyUnicode(t.unicode);
    const space = (cp: number) => this.uni.isSpace(cp);
    const phones = (text: string) => fromText(text, space);
    for (const [word, cls, form, final] of t.functionWords) {
      this.functions.set(word, { cls, form: phones(form), final: final === null ? null : phones(final) });
    }
    for (const [word, text] of t.exceptions) this.exceptions.set(word, phones(text));
    for (const [letter, text] of t.letters) this.letters.set(letter, phones(text));
    for (const [raw, text] of t.caseLexicon) this.caseLexicon.set(raw, phones(text));
    this.lexicon = new Lexicon(files.lexicon);
    this.model = new G2P(files.g2p, options.precision ?? 'float32');
    if (this.model.settings.letters !== t.g2pLetters) throw new Error('g2p.bin and tables.json do not belong together');
    this.normalizer = new Normalizer((word) => this.isWord(word), t, this.uni);
  }

  static load(files: FrontendFiles, options: FrontendOptions = {}): Frontend {
    return new Frontend(files, options);
  }

  /** G2P arithmetic in use. */
  get precision(): Precision {
    return this.model.precision;
  }

  /** tiny_voca.text.phonemize(text) */
  phonemize(text: string): Phonemized {
    if (typeof text !== 'string' || !this.uni.strip(text)) throw new FrontendError('empty', 'text must not be empty');
    return this.tokenize(this.pieces(text));
  }

  /** Phonemizer.is_word */
  isWord(word: string): boolean {
    const w = word.toLowerCase();
    return this.exceptions.has(w) || this.lexicon.has(w) || this.functions.has(w);
  }

  /** Phonemizer.known */
  private known(word: string): Phone[] | null {
    return this.exceptions.get(word) ?? this.lexicon.get(word);
  }

  /** Phonemizer.spell */
  private spell(letters: string): Phone[] {
    const out: Phone[] = [];
    for (const ch of letters.toLowerCase()) {
      const phones = this.letters.get(ch);
      if (phones) out.push(...phones);
    }
    return out.length ? settleStress(out) : [];
  }

  /** Phonemizer.word: lexicon, morphology, contractions, G2P, spelling (memoized; depends on the word only). */
  word(token: string): Phone[] {
    const w = token.toLowerCase();
    const cached = this.cache.get(w);
    if (cached) return cached;
    const memo = new Map<string, Phone[] | null>();
    const known = (word: string): Phone[] | null => {
      let v = memo.get(word);
      if (v === undefined) {
        v = this.known(word);
        memo.set(word, v);
      }
      return v;
    };
    const compoundPart = (part: string): Phone[] | null => (part.length < 3 ? null : known(part));
    let phones = known(w);
    if (phones === null) phones = derive(w, known, compoundPart);
    if (phones === null && w.includes("'")) {
      // contractions: "geht's" -> geht + s
      if (w.endsWith("'s") && w.length > 2) {
        const stem = w.slice(0, -2);
        let base = known(stem);
        if (base === null || base.length === 0) base = derive(stem, known, compoundPart);
        if (base !== null) phones = [...base, PHONES.indexOf('s')];
      }
    }
    if (phones === null) phones = this.model.predict(w);
    if (!phones.length) phones = this.spell(w);
    phones = settleStress(phones);
    if (this.cache.size >= CACHE_LIMIT) this.cache.clear();
    this.cache.set(w, phones);
    return phones;
  }

  /** Phonemizer.pieces */
  private pieces(text: string): Piece[] {
    const out: Piece[] = [];
    for (const clause of this.normalizer.clauses(text)) {
      if (clause.punct) {
        out.push(clause);
        continue;
      }
      const units: Unit[] = [];
      const unit = (phones: Phone[], keepStress = false, stressClass = 'content', finalPhones: Phone[] | null = null) =>
        units.push({ phones, stressClass, finalPhones, keepStress });
      clause.tokens.forEach(([kind, rawTok], index) => {
        const tok = rawTok.toLowerCase();
        if (kind === 'spell' && !this.exceptions.has(tok)) {
          const phones = this.spell(tok);
          if (phones.length) unit(phones, true);
          return;
        }
        const caseEntry = index > 0 ? this.caseLexicon.get(rawTok) : undefined;
        if (caseEntry !== undefined) {
          unit(settleStress(caseEntry));
        } else if (this.exceptions.has(tok)) {
          unit(this.word(tok), true);
        } else {
          const fn = this.functions.get(tok);
          if (fn !== undefined) {
            unit(fn.form, false, fn.cls, fn.final);
          } else {
            const phones = this.word(tok);
            if (phones.length) unit(phones);
          }
        }
      });
      // sentence.apply: a clause-final "uf" function word takes its stressed form
      const last = units.length - 1;
      units.forEach((u, i) => {
        if (!u.keepStress && i === last && u.stressClass === 'uf' && u.finalPhones !== null) u.phones = u.finalPhones;
      });
      // sentence.groups (no unit attaches)
      const words = units.map((u) => u.phones).filter((p) => p.length);
      if (words.length) out.push({ punct: false, words });
    }
    return out;
  }

  /** tiny_voca.text.tokenize; every phone dizione produces is in the inventory, so canonical() is the identity. */
  private tokenize(pieces: Piece[]): Phonemized {
    const ids: number[] = [BOS_ID];
    const stress: number[] = [0];
    let lastIsPhone = false;
    for (const piece of pieces) {
      if (piece.punct) {
        const id = SYMBOLS.indexOf(piece.value);
        if (ids[ids.length - 1] !== id) {
          ids.push(id);
          stress.push(0);
          lastIsPhone = false;
        }
        continue;
      }
      for (const word of piece.words) {
        if (lastIsPhone) {
          ids.push(SP_ID);
          stress.push(0);
        }
        for (const code of word) {
          ids.push(PHONE_BASE + phoneIndex(code));
          stress.push(code >> 6);
          lastIsPhone = true;
        }
      }
    }
    ids.push(EOS_ID);
    stress.push(0);
    if (!ids.some((id) => id >= PHONE_BASE)) throw new FrontendError('nothing', 'the text has nothing to pronounce');
    return { ids, stress, symbols: ids.map((id) => SYMBOLS[id]), unknown: [] };
  }
}
