// Translates the subset of Python `re` syntax the original normalizer uses into
// JavaScript RegExp source with Python's (Unicode 15.0, CPython 3.12) meaning of
// \d \s \w \b, $ and re.IGNORECASE, so the result does not depend on the
// JavaScript engine's Unicode tables:
//   \d  decimal digits (category Nd)          \s  str.isspace()
//   \w  str.isalnum() or "_"                    \b  boundary between \w and not \w
//   $   end of text or before a final "\n"      .   any character but "\n"
//   IGNORECASE: every literal and class member is replaced by the code points that
//   Python's sre matches for it (lower-case folding plus its extra cases such as
//   i/ı/İ, s/ſ, k/K), taken from the generated tables.
// Supported: literals, escapes, classes with ranges and \d\s\w, groups (?P<name>..),
// (?:..), (?=..), (?!..), (?<=..), (?<!..), alternation and greedy/lazy quantifiers.
// Anything else throws, so an unsupported pattern cannot be mistranslated silently.

import { escapeCodePoint, PyUnicode, RangeSet } from './unicode.js';

/** The sets \w, \d and \s stand for (Python's, or a subset that is exact on a given text). */
export interface CategorySets {
  word: RangeSet;
  digit: RangeSet;
  space: RangeSet;
}

export interface PyMatch {
  /** m.group(name or index): null where Python returns None. */
  group(key: string | number): string | null;
}

const SYNTAX = new Set([...'()[]{}?*+|^$\\.'].map((c) => c.codePointAt(0)!));

class Translator {
  private pos = 0;
  private readonly cps: number[];
  private readonly wordClass: string;

  constructor(private readonly pattern: string, private readonly ignoreCase: boolean, private readonly uni: PyUnicode,
    private readonly sets: CategorySets) {
    this.cps = Array.from(pattern, (c) => c.codePointAt(0)!);
    this.wordClass = `[${sets.word.classBody()}]`;
  }

  translate(): string {
    const out = this.alternation();
    if (this.pos !== this.cps.length) this.fail('unbalanced parenthesis');
    return out;
  }

  private fail(message: string): never {
    throw new Error(`pyre: ${message} at ${this.pos} in ${JSON.stringify(this.pattern)}`);
  }

  private peek(offset = 0): string {
    const cp = this.cps[this.pos + offset];
    return cp === undefined ? '' : String.fromCodePoint(cp);
  }

  private startsWith(text: string): boolean {
    const want = Array.from(text);
    return want.every((c, i) => this.peek(i) === c);
  }

  private alternation(): string {
    let out = this.sequence();
    while (this.peek() === '|') {
      this.pos++;
      out += '|' + this.sequence();
    }
    return out;
  }

  private sequence(): string {
    let out = '';
    while (this.pos < this.cps.length && this.peek() !== '|' && this.peek() !== ')') {
      out += this.atom() + this.quantifier();
    }
    return out;
  }

  private quantifier(): string {
    let q = '';
    const c = this.peek();
    if (c === '?' || c === '*' || c === '+') {
      q = c;
      this.pos++;
    } else if (c === '{') {
      let j = this.pos + 1;
      let body = '';
      while (j < this.cps.length && this.cps[j] !== 0x7d) body += String.fromCodePoint(this.cps[j++]);
      if (!/^\d+(,\d*)?$/.test(body)) this.fail('unsupported brace');
      q = `{${body}}`;
      this.pos = j + 1;
    } else {
      return '';
    }
    if (this.peek() === '?') {
      q += '?';
      this.pos++;
    }
    if ('?*+{'.includes(this.peek()) && this.peek() !== '') this.fail('possessive or repeated quantifier');
    return q;
  }

  private atom(): string {
    const c = this.peek();
    if (c === '(') return this.group();
    if (c === '[') return this.charClass();
    if (c === '\\') return this.escape();
    this.pos++;
    if (c === '.') return '[^\\n]';
    if (c === '^') return '(?<![\\s\\S])';
    if (c === '$') return '(?=\\n?(?![\\s\\S]))';
    if (c === '?' || c === '*' || c === '+' || c === '{' || c === ')') this.fail(`unexpected ${c}`);
    return this.literal(c.codePointAt(0)!);
  }

  private group(): string {
    this.pos++;
    let open: string;
    if (this.startsWith('?P<')) {
      this.pos += 3;
      let name = '';
      while (this.peek() !== '>' && this.peek() !== '') name += this.peek(), this.pos++;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) this.fail('bad group name');
      this.pos++;
      open = `(?<${name}>`;
    } else if (this.startsWith('?:') || this.startsWith('?=') || this.startsWith('?!')) {
      open = '(' + this.peek() + this.peek(1);
      this.pos += 2;
    } else if (this.startsWith('?<=') || this.startsWith('?<!')) {
      open = '(?<' + this.peek(2);
      this.pos += 3;
    } else if (this.peek() === '?') {
      this.fail('unsupported group');
    } else {
      open = '(';
    }
    const body = this.alternation();
    if (this.peek() !== ')') this.fail('missing )');
    this.pos++;
    return open + body + ')';
  }

  private categorySet(letter: string): RangeSet | null {
    switch (letter) {
      case 'd': return this.sets.digit;
      case 's': return this.sets.space;
      case 'w': return this.sets.word;
      default: return null;
    }
  }

  private escape(): string {
    this.pos++;
    const c = this.peek();
    if (c === '') this.fail('trailing backslash');
    this.pos++;
    const set = this.categorySet(c.toLowerCase());
    if (set && 'dsw'.includes(c)) return `[${set.classBody()}]`;
    if (set && 'DSW'.includes(c)) return `[^${set.classBody()}]`;
    const w = this.wordClass;
    if (c === 'b') return `(?:(?<=${w})(?!${w})|(?<!${w})(?=${w}))`;
    if (c === 'B') return `(?:(?<=${w})(?=${w})|(?<!${w})(?!${w}))`;
    if (/[A-Za-z0-9]/.test(c)) this.fail(`unsupported escape \\${c}`);
    return this.literal(c.codePointAt(0)!);
  }

  private literal(cp: number): string {
    if (!this.ignoreCase) return escapeCodePoint(cp);
    const variants = this.uni.caseVariants(cp);
    if (variants.length === 1) return escapeCodePoint(cp);
    return `[${RangeSet.of(variants).classBody()}]`;
  }

  private charClass(): string {
    this.pos++;
    let negate = false;
    if (this.peek() === '^') {
      negate = true;
      this.pos++;
    }
    const members: number[] = [];
    let sets: RangeSet | null = null;
    let first = true;
    for (;;) {
      const c = this.peek();
      if (c === '') this.fail('unterminated class');
      if (c === ']' && !first) {
        this.pos++;
        break;
      }
      first = false;
      let lo: number;
      if (c === '\\') {
        this.pos++;
        const e = this.peek();
        this.pos++;
        const set = this.categorySet(e);
        if (set) {
          // \d \s \w do not change under IGNORECASE
          sets = sets ? sets.union(set) : set;
          continue;
        }
        if (/[A-Za-z0-9]/.test(e)) this.fail(`unsupported class escape \\${e}`);
        lo = e.codePointAt(0)!;
      } else {
        this.pos++;
        lo = c.codePointAt(0)!;
      }
      let hi = lo;
      if (this.peek() === '-' && this.peek(1) !== ']' && this.peek(1) !== '') {
        this.pos++;
        let h = this.peek();
        this.pos++;
        if (h === '\\') {
          h = this.peek();
          this.pos++;
          if (/[A-Za-z0-9]/.test(h)) this.fail('unsupported range end');
        }
        hi = h.codePointAt(0)!;
        if (hi < lo) this.fail('bad range');
      }
      if (hi - lo > 0x2000) this.fail('range too large');
      for (let cp = lo; cp <= hi; cp++) {
        if (this.ignoreCase) members.push(...this.uni.caseVariants(cp));
        else members.push(cp);
      }
    }
    let set = RangeSet.of(members);
    if (sets) set = set.union(sets);
    return `[${negate ? '^' : ''}${set.classBody()}]`;
  }
}

/**
 * Compile a Python pattern to a global, Unicode-mode JavaScript RegExp. `sets` may
 * narrow \w \d \s to the characters a text can contain (see Normalizer), which keeps
 * the expressions small; by default they are Python's full sets.
 */
export function compilePy(pattern: string, uni: PyUnicode, ignoreCase = false,
  sets: CategorySets = { word: uni.word, digit: uni.decimal, space: uni.space }): RegExp {
  return new RegExp(new Translator(pattern, ignoreCase, uni, sets).translate(), 'gu');
}

/** re.escape for building alternations out of data (escapes what the translator treats as syntax). */
export function pyEscape(text: string): string {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    out += SYNTAX.has(cp) || cp === 0x2d ? '\\' + ch : ch;
  }
  return out;
}

/** re.sub(pattern, repl, text) with a literal or a function replacement. */
export function pySub(re: RegExp, text: string, repl: string | ((m: PyMatch) => string)): string {
  if (!re.global) throw new Error('pySub needs a global RegExp');
  if (typeof repl === 'string') {
    if (repl.includes('\\')) throw new Error('backslash templates are not supported');
    return text.replace(re, () => repl);
  }
  return text.replace(re, (...args: unknown[]) => {
    let n = 1;
    while (typeof args[n] !== 'number') n++;
    const groups = args[args.length - 1];
    const named = typeof groups === 'object' && groups !== null ? (groups as Record<string, string | undefined>) : undefined;
    const match: PyMatch = {
      group(key) {
        let value: unknown;
        if (typeof key === 'number') {
          if (key < 0 || key >= n) throw new Error(`no group ${key}`);
          value = args[key];
        } else {
          if (!named || !(key in named)) throw new Error(`no group ${key}`);
          value = named[key];
        }
        return value === undefined ? null : (value as string);
      },
    };
    return repl(match);
  });
}
