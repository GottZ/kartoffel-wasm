// Reader of lexicon.bin (format: tools/build_frontend_data.py). Lookups are a
// binary search over the block heads and a scan within one block, directly on the
// bytes; nothing is materialized per entry.

import type { Phone } from './symbols.js';

const MAGIC = 'KTVLEX01';
const HEADER = 28;

export class Lexicon {
  readonly size: number;
  private readonly block: number;
  private readonly prefix: Uint8Array;
  private readonly suffixLen: Uint8Array;
  private readonly valueLen: Uint8Array;
  private readonly suffixes: Uint8Array;
  private readonly values: Uint8Array;
  /** start of each block in suffixes / values */
  private readonly blockKey: Uint32Array;
  private readonly blockValue: Uint32Array;
  private readonly key = new Uint8Array(256);

  constructor(data: Uint8Array) {
    for (let i = 0; i < MAGIC.length; i++) {
      if (data[i] !== MAGIC.charCodeAt(i)) throw new Error('lexicon.bin: bad magic');
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const n = view.getUint32(8, true);
    this.block = view.getUint32(12, true);
    const suffixTotal = view.getUint32(16, true);
    const valueTotal = view.getUint32(20, true);
    if (view.getUint32(24, true) !== 56) throw new Error('lexicon.bin: unexpected phone alphabet');
    if (HEADER + 3 * n + suffixTotal + valueTotal !== data.byteLength) throw new Error('lexicon.bin: size mismatch');
    this.size = n;
    this.prefix = data.subarray(HEADER, HEADER + n);
    this.suffixLen = data.subarray(HEADER + n, HEADER + 2 * n);
    this.valueLen = data.subarray(HEADER + 2 * n, HEADER + 3 * n);
    const start = HEADER + 3 * n;
    this.suffixes = data.subarray(start, start + suffixTotal);
    this.values = data.subarray(start + suffixTotal, start + suffixTotal + valueTotal);
    const blocks = Math.ceil(n / this.block);
    this.blockKey = new Uint32Array(blocks);
    this.blockValue = new Uint32Array(blocks);
    let k = 0;
    let v = 0;
    const suffixLen = this.suffixLen;
    const valueLen = this.valueLen;
    for (let b = 0, i = 0; b < blocks; b++) {
      this.blockKey[b] = k;
      this.blockValue[b] = v;
      const end = Math.min(i + this.block, n);
      for (; i < end; i++) {
        k += suffixLen[i];
        v += valueLen[i];
      }
    }
    if (k !== suffixTotal || v !== valueTotal) throw new Error('lexicon.bin: lengths do not add up');
  }

  /** Compare the full key heading block b with word; negative if the head sorts first. */
  private compareHead(b: number, word: string): number {
    const i = b * this.block;
    const start = this.blockKey[b];
    const len = this.suffixLen[i];
    const s = this.suffixes;
    const n = Math.min(len, word.length);
    for (let j = 0; j < n; j++) {
      const d = s[start + j] - word.charCodeAt(j);
      if (d) return d;
    }
    return len - word.length;
  }

  /** Index of the entry for word, or -1, and the offset of its phones. */
  private find(word: string): [number, number] {
    for (let j = 0; j < word.length; j++) if (word.charCodeAt(j) > 0xff) return [-1, 0];
    const blocks = this.blockKey.length;
    if (!blocks || this.compareHead(0, word) > 0) return [-1, 0];
    let lo = 0;
    let hi = blocks - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.compareHead(mid, word) <= 0) lo = mid;
      else hi = mid - 1;
    }
    const key = this.key;
    let i = lo * this.block;
    const end = Math.min(i + this.block, this.size);
    let k = this.blockKey[lo];
    let v = this.blockValue[lo];
    let keyLen = 0;
    const s = this.suffixes;
    for (; i < end; i++) {
      const p = this.prefix[i];
      const l = this.suffixLen[i];
      for (let j = 0; j < l; j++) key[p + j] = s[k + j];
      k += l;
      keyLen = p + l;
      // compare key[0..keyLen) with word
      const n = Math.min(keyLen, word.length);
      let d = 0;
      for (let j = 0; j < n && !d; j++) d = key[j] - word.charCodeAt(j);
      if (!d) d = keyLen - word.length;
      if (d === 0) return [i, v];
      if (d > 0) return [-1, 0];
      v += this.valueLen[i];
    }
    return [-1, 0];
  }

  has(word: string): boolean {
    return this.find(word)[0] >= 0;
  }

  /** Phones of word (codes as in symbols.ts), or null. */
  get(word: string): Phone[] | null {
    const [i, v] = this.find(word);
    if (i < 0) return null;
    return Array.from(this.values.subarray(v, v + this.valueLen[i]));
  }

  /** All entries in key order (for tests). */
  *entries(): Generator<[string, Phone[]]> {
    let k = 0;
    let v = 0;
    let key = '';
    for (let i = 0; i < this.size; i++) {
      const l = this.suffixLen[i];
      key = key.slice(0, this.prefix[i]) + String.fromCharCode(...this.suffixes.subarray(k, k + l));
      k += l;
      yield [key, Array.from(this.values.subarray(v, v + this.valueLen[i]))];
      v += this.valueLen[i];
    }
  }
}
