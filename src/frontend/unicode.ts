// Python's character semantics (CPython 3.12, Unicode 15.0) from tables made by
// tools/build_frontend_data.py, so results do not depend on the Unicode version
// of the JavaScript engine.

export interface UnicodeTables {
  python: string;
  version: string;
  space: number[];
  alpha: number[];
  word: number[];
  decimalStarts: number[];
  unassigned: number[];
  ignoreCaseDomain: number;
  ignoreCase: Record<string, number[]>;
}

/** Sorted, disjoint, inclusive code point ranges given as [lo0, hi0, lo1, hi1, ...]. */
export class RangeSet {
  readonly bounds: Uint32Array;

  constructor(flat: readonly number[]) {
    if (flat.length % 2) throw new Error('range list of odd length');
    for (let i = 0; i < flat.length; i += 2) {
      if (flat[i] > flat[i + 1] || (i && flat[i] <= flat[i - 1])) throw new Error('range list not sorted');
    }
    this.bounds = Uint32Array.from(flat);
  }

  static of(codePoints: Iterable<number>): RangeSet {
    const sorted = [...new Set(codePoints)].sort((a, b) => a - b);
    const flat: number[] = [];
    for (const cp of sorted) {
      if (flat.length && flat[flat.length - 1] === cp - 1) flat[flat.length - 1] = cp;
      else flat.push(cp, cp);
    }
    return new RangeSet(flat);
  }

  has(cp: number): boolean {
    const b = this.bounds;
    let lo = 0;
    let hi = (b.length >> 1) - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cp < b[2 * mid]) hi = mid - 1;
      else if (cp > b[2 * mid + 1]) lo = mid + 1;
      else return true;
    }
    return false;
  }

  union(other: RangeSet): RangeSet {
    const points: number[] = [];
    for (const set of [this, other]) {
      for (let i = 0; i < set.bounds.length; i += 2) {
        if (set.bounds[i + 1] - set.bounds[i] > 0x10000) throw new Error('range too large to merge');
        for (let cp = set.bounds[i]; cp <= set.bounds[i + 1]; cp++) points.push(cp);
      }
    }
    return RangeSet.of(points);
  }

  /** The members below `limit` plus those of `extra` that are members. */
  restrict(limit: number, extra: readonly number[]): RangeSet {
    const points: number[] = [];
    const b = this.bounds;
    for (let i = 0; i < b.length && b[i] < limit; i += 2) {
      for (let cp = b[i]; cp <= b[i + 1] && cp < limit; cp++) points.push(cp);
    }
    for (const cp of extra) if (this.has(cp)) points.push(cp);
    return RangeSet.of(points);
  }

  /** Body of a JavaScript character class (for the u flag), without brackets. */
  classBody(): string {
    let out = '';
    const b = this.bounds;
    for (let i = 0; i < b.length; i += 2) {
      out += escapeCodePoint(b[i]);
      if (b[i + 1] > b[i]) out += (b[i + 1] === b[i] + 1 ? '' : '-') + escapeCodePoint(b[i + 1]);
    }
    return out;
  }
}

export function escapeCodePoint(cp: number): string {
  if ((cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) {
    return String.fromCharCode(cp);
  }
  return `\\u{${cp.toString(16)}}`;
}

/** Thrown where the Python original raises something other than the front end's own errors. */
export class PythonError extends Error {
  constructor(readonly pyType: string, readonly pyMessage: string) {
    super(`${pyType}: ${pyMessage}`);
    this.name = 'PythonError';
  }
}

const INT_MAX_STR_DIGITS = 4300; // sys.get_int_max_str_digits() default

export class PyUnicode {
  readonly space: RangeSet;
  readonly alpha: RangeSet;
  readonly word: RangeSet;
  readonly decimal: RangeSet;
  readonly unassigned: RangeSet;
  readonly decimalStarts: Uint32Array;
  readonly ignoreCaseDomain: number;
  private readonly ignoreCase: Map<number, number[]>;
  private readonly unassignedRe: RegExp;

  constructor(t: UnicodeTables) {
    this.space = new RangeSet(t.space);
    this.alpha = new RangeSet(t.alpha);
    this.word = new RangeSet(t.word);
    this.unassigned = new RangeSet(t.unassigned);
    this.decimalStarts = Uint32Array.from(t.decimalStarts);
    const decimal: number[] = [];
    for (const start of t.decimalStarts) decimal.push(start, start + 9);
    this.decimal = new RangeSet(decimal);
    this.ignoreCaseDomain = t.ignoreCaseDomain;
    this.ignoreCase = new Map(Object.entries(t.ignoreCase).map(([k, v]) => [Number(k), v]));
    this.unassignedRe = new RegExp(`[${this.unassigned.classBody()}]`, 'u');
  }

  isSpace(cp: number): boolean {
    // fast path for the common characters
    if (cp < 0x80) return cp === 0x20 || (cp >= 0x09 && cp <= 0x0d) || (cp >= 0x1c && cp <= 0x1f);
    return this.space.has(cp);
  }

  isAlpha(cp: number): boolean {
    if (cp < 0x80) return (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
    return this.alpha.has(cp);
  }

  /** Value of a decimal digit (category Nd, what re's \d and int() accept), -1 otherwise. */
  digitValue(cp: number): number {
    if (cp < 0x80) return cp >= 0x30 && cp <= 0x39 ? cp - 0x30 : -1;
    const s = this.decimalStarts;
    let lo = 0;
    let hi = s.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cp < s[mid]) hi = mid - 1;
      else if (cp > s[mid] + 9) lo = mid + 1;
      else return cp - s[mid];
    }
    return -1;
  }

  /** Every code point that Python's re.IGNORECASE lets match the literal cp. */
  caseVariants(cp: number): number[] {
    if (cp >= this.ignoreCaseDomain) {
      throw new Error(`no IGNORECASE data for U+${cp.toString(16)} (table covers code points below U+${this.ignoreCaseDomain.toString(16)})`);
    }
    return this.ignoreCase.get(cp) ?? [cp];
  }

  /** str.strip() without arguments. */
  strip(s: string): string {
    let start = 0;
    let end = s.length;
    // all Python whitespace is in the BMP, so code units are enough here
    while (start < end && this.isSpace(s.charCodeAt(start))) start++;
    while (end > start && this.isSpace(s.charCodeAt(end - 1))) end--;
    return s.slice(start, end);
  }

  /**
   * unicodedata.normalize("NFC", s) as Python 3.12 computes it. Code points that
   * Unicode 15.0 leaves unassigned are starters without mappings there, so the text is
   * normalized in the runs between them; newer engines then cannot compose characters
   * Python does not know. Normalization of assigned characters is stable across
   * Unicode versions.
   */
  nfc(s: string): string {
    if (!this.unassignedRe.test(s)) return s.normalize('NFC');
    let out = '';
    let run = 0;
    for (let i = 0; i < s.length; ) {
      const cp = s.codePointAt(i)!;
      const width = cp > 0xffff ? 2 : 1;
      if (this.unassigned.has(cp)) {
        out += s.slice(run, i).normalize('NFC') + s.slice(i, i + width);
        run = i + width;
      }
      i += width;
    }
    return out + s.slice(run).normalize('NFC');
  }

  /** int(s) for a string of decimal digits (any script), as an exact integer. */
  int(s: string): bigint {
    let digits = 0;
    let value = 0n;
    let chunk = 0;
    let chunkDigits = 0;
    for (const ch of s) {
      const d = this.digitValue(ch.codePointAt(0)!);
      if (d < 0) throw new PythonError('ValueError', `invalid literal for int() with base 10: ${pyRepr(s)}`);
      digits++;
      chunk = chunk * 10 + d;
      if (++chunkDigits === 15) {
        value = value * 1_000_000_000_000_000n + BigInt(chunk);
        chunk = 0;
        chunkDigits = 0;
      }
    }
    if (digits === 0) throw new PythonError('ValueError', `invalid literal for int() with base 10: ${pyRepr(s)}`);
    if (digits > INT_MAX_STR_DIGITS) {
      throw new PythonError('ValueError', `Exceeds the limit (${INT_MAX_STR_DIGITS} digits) for integer string conversion: value has ${digits} digits; use sys.set_int_max_str_digits() to increase the limit`);
    }
    return value * 10n ** BigInt(chunkDigits) + BigInt(chunk);
  }
}

/** Number of code points (Python len). */
export function cpLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

/** repr() of a str, enough for error messages (quotes and backslash escapes). */
export function pyRepr(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (ch === '\\' || ch === quote) out += '\\' + ch;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (cp < 0x20 || cp === 0x7f) out += '\\x' + cp.toString(16).padStart(2, '0');
    else out += ch;
  }
  return out + quote;
}
