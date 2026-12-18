// German BiGRU-CTC letter-to-phone model (dizione/g2p.py), forward pass in plain
// JavaScript. The original computes in numpy float32 with OpenBLAS; the result only
// passes through argmax. Precision 'float32' rounds to float32 wherever numpy stores
// a float32 array and reproduces numpy's pairwise float32 sums, with dot products
// accumulated in float64 and rounded once; 'float64' never rounds; 'float32-sequential'
// accumulates dot products in float32 one term at a time. The default was chosen by
// measuring argmax flips against the Python model (see tools and test/lib).

import { isVowelIndex, Phone, phoneIndexOf } from './symbols.js';

export type Precision = 'float32' | 'float64' | 'float32-sequential';

const MAGIC = 'KTVG2P01';

interface Settings {
  width: number;
  hidden: number;
  convs: number;
  kernel: number;
  layers: number;
  slots: number;
  letters: string;
  symbols: string[];
}

interface Header {
  settings: Settings;
  tensors: { name: string; shape: number[]; offset: number }[];
}

type Vec = Float32Array | Float64Array;

/** numpy's float32 add.reduce over a contiguous row: 0 + pairwise_sum(row). */
function pairwiseSum32(a: Vec, start: number, n: number): number {
  const f = Math.fround;
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res = f(res + a[start + i]);
    return res;
  }
  if (n <= 128) {
    let r0 = a[start], r1 = a[start + 1], r2 = a[start + 2], r3 = a[start + 3];
    let r4 = a[start + 4], r5 = a[start + 5], r6 = a[start + 6], r7 = a[start + 7];
    let i = 8;
    const stop = n - (n % 8);
    for (; i < stop; i += 8) {
      const p = start + i;
      r0 = f(r0 + a[p]); r1 = f(r1 + a[p + 1]); r2 = f(r2 + a[p + 2]); r3 = f(r3 + a[p + 3]);
      r4 = f(r4 + a[p + 4]); r5 = f(r5 + a[p + 5]); r6 = f(r6 + a[p + 6]); r7 = f(r7 + a[p + 7]);
    }
    let res = f(f(f(r0 + r1) + f(r2 + r3)) + f(f(r4 + r5) + f(r6 + r7)));
    for (; i < n; i++) res = f(res + a[start + i]);
    return res;
  }
  let n2 = Math.floor(n / 2);
  n2 -= n2 % 8;
  return f(pairwiseSum32(a, start, n2) + pairwiseSum32(a, start + n2, n - n2));
}

function plainSum(a: Vec, start: number, n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) s += a[start + i];
  return s;
}

/** y[j] = W[j, :] . x[xo .. xo + n), float64 accumulation in order, four rows at a time. */
function matvec64(w: Float32Array, rows: number, n: number, x: Vec, xo: number, y: Float64Array): void {
  let j = 0;
  for (; j + 3 < rows; j += 4) {
    const o0 = j * n;
    const o1 = o0 + n;
    const o2 = o1 + n;
    const o3 = o2 + n;
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let i = 0; i < n; i++) {
      const v = x[xo + i];
      s0 += w[o0 + i] * v;
      s1 += w[o1 + i] * v;
      s2 += w[o2 + i] * v;
      s3 += w[o3 + i] * v;
    }
    y[j] = s0;
    y[j + 1] = s1;
    y[j + 2] = s2;
    y[j + 3] = s3;
  }
  for (; j < rows; j++) {
    const o = j * n;
    let s = 0;
    for (let i = 0; i < n; i++) s += w[o + i] * x[xo + i];
    y[j] = s;
  }
}

/** The same with float32 arithmetic, one term after the other. */
function matvecSequential32(w: Float32Array, rows: number, n: number, x: Vec, xo: number, y: Float64Array): void {
  const f = Math.fround;
  for (let j = 0; j < rows; j++) {
    const o = j * n;
    let s = 0;
    for (let i = 0; i < n; i++) s = f(s + f(w[o + i] * x[xo + i]));
    y[j] = s;
  }
}

export class G2P {
  readonly settings: Settings;
  readonly parameters: number;
  private readonly w: Map<string, Float32Array> = new Map();
  private readonly letterIndex: Map<string, number>;
  /** CTC label -> phone code, or -1 for labels that are no phone (and the blank). */
  private readonly labelPhone: Int32Array;
  private readonly f32: boolean;
  private readonly sequential: boolean;
  private readonly round: (x: number) => number;
  private readonly sum: (a: Vec, start: number, n: number) => number;
  /** convs__{block}__weight[:, :, k] as row-major (out, in) matrices, per block and k */
  private readonly kernels: Float32Array[][] = [];

  constructor(data: Uint8Array, readonly precision: Precision = 'float32') {
    for (let i = 0; i < MAGIC.length; i++) {
      if (data[i] !== MAGIC.charCodeAt(i)) throw new Error('g2p.bin: bad magic');
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const length = view.getUint32(8, true);
    let json = '';
    for (let i = 12; i < 12 + length; i++) {
      if (data[i] > 0x7f) throw new Error('g2p.bin: header is not ASCII');
      json += String.fromCharCode(data[i]);
    }
    const header = JSON.parse(json) as Header;
    this.settings = header.settings;
    const start = 12 + length;
    let parameters = 0;
    const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
    for (const t of header.tensors) {
      const size = t.shape.reduce((a, b) => a * b, 1);
      const begin = start + 4 * t.offset;
      if (begin + 4 * size > data.byteLength) throw new Error(`g2p.bin: tensor ${t.name} out of range`);
      let array: Float32Array;
      if (littleEndian && (data.byteOffset + begin) % 4 === 0) {
        array = new Float32Array(data.buffer, data.byteOffset + begin, size);
      } else {
        array = new Float32Array(size);
        for (let i = 0; i < size; i++) array[i] = view.getFloat32(begin + 4 * i, true);
      }
      this.w.set(t.name, array);
      parameters += size;
    }
    this.parameters = parameters;
    this.letterIndex = new Map(Array.from(this.settings.letters, (c, i) => [c, i + 1]));
    this.labelPhone = new Int32Array(this.settings.symbols.length + 1).fill(-1);
    this.settings.symbols.forEach((tok, i) => {
      const first = tok.codePointAt(0);
      const stress = first === 0x2c8 ? 1 : first === 0x2cc ? 2 : 0;
      const phone = stress ? tok.slice(1) : tok;
      const index = phoneIndexOf(phone);
      if (index !== undefined) this.labelPhone[i + 1] = index | ((isVowelIndex(index) ? stress : 0) << 6);
    });
    this.f32 = precision !== 'float64';
    this.sequential = precision === 'float32-sequential';
    this.round = this.f32 ? Math.fround : (x: number) => x;
    this.sum = this.f32 ? pairwiseSum32 : plainSum;
    for (let block = 0; block < this.settings.convs; block++) {
      const shape = header.tensors.find((t) => t.name === `convs__${block}__weight`)?.shape;
      if (!shape || shape.length !== 3) throw new Error('g2p.bin: bad conv weight');
      const [outCh, inCh, kernel] = shape;
      const weight = this.weight(`convs__${block}__weight`);
      const perK: Float32Array[] = [];
      for (let k = 0; k < kernel; k++) {
        const m = new Float32Array(outCh * inCh);
        for (let o = 0; o < outCh; o++) for (let c = 0; c < inCh; c++) m[o * inCh + c] = weight[(o * inCh + c) * kernel + k];
        perK.push(m);
      }
      this.kernels.push(perK);
    }
  }

  private weight(name: string): Float32Array {
    const w = this.w.get(name);
    if (!w) throw new Error(`g2p.bin: no tensor ${name}`);
    return w;
  }

  private alloc(n: number): Vec {
    return this.f32 ? new Float32Array(n) : new Float64Array(n);
  }

  /** Model.spellable: lower-case, keep the model's letters (also from NFKD parts), strip "'". */
  spellable(word: string): string {
    let out = '';
    for (const ch of word.toLowerCase().normalize('NFC')) {
      if (this.letterIndex.has(ch)) out += ch;
      else for (const c of ch.normalize('NFKD')) if (this.letterIndex.has(c)) out += c;
    }
    return out.replace(/^'+|'+$/g, '');
  }

  /** y[j] = W[j, :] . x[xo .. xo + n) for j < rows (W row-major), in the chosen precision. */
  private matvec(w: Float32Array, rows: number, n: number, x: Vec, xo: number, y: Float64Array): void {
    if (this.sequential) matvecSequential32(w, rows, n, x, xo, y);
    else matvec64(w, rows, n, x, xo, y);
  }

  private layerNorm(x: Vec, rows: number, cols: number, weight: Float32Array, bias: Float32Array): Vec {
    const r = this.round;
    const out = this.alloc(rows * cols);
    const centered = this.alloc(cols);
    const squared = this.alloc(cols);
    for (let t = 0; t < rows; t++) {
      const o = t * cols;
      const mean = r(this.sum(x, o, cols) / cols);
      for (let c = 0; c < cols; c++) {
        centered[c] = x[o + c] - mean;
        squared[c] = centered[c] * centered[c];
      }
      const variance = r(this.sum(squared, 0, cols) / cols);
      const deviation = r(Math.sqrt(r(variance + r(1e-5))));
      for (let c = 0; c < cols; c++) out[o + c] = r(r(centered[c] / deviation) * weight[c]) + bias[c];
    }
    return out;
  }

  private conv(x: Vec, rows: number, width: number, kernels: Float32Array[], bias: Float32Array): Vec {
    const r = this.round;
    const outCh = bias.length;
    const pad = kernels.length >> 1;
    const out = this.alloc(rows * outCh);
    const product = new Float64Array(outCh);
    for (let t = 0; t < rows; t++) for (let o = 0; o < outCh; o++) out[t * outCh + o] = bias[o];
    // out += padded[k:k+T] @ weight[:, :, k].T for each k, as numpy does it
    for (let k = 0; k < kernels.length; k++) {
      for (let t = 0; t < rows; t++) {
        const src = t + k - pad;
        if (src < 0 || src >= rows) continue; // a padded row of zeros adds exactly zero
        this.matvec(kernels[k], outCh, width, x, src * width, product);
        for (let o = 0; o < outCh; o++) out[t * outCh + o] = r(out[t * outCh + o] + r(product[o]));
      }
    }
    return out;
  }

  private gru(x: Vec, rows: number, inSize: number, prefix: string, reverse: boolean): Vec {
    const r = this.round;
    const wIh = this.weight(`gru__weight_ih_${prefix}`);
    const wHh = this.weight(`gru__weight_hh_${prefix}`);
    const bIh = this.weight(`gru__bias_ih_${prefix}`);
    const bHh = this.weight(`gru__bias_hh_${prefix}`);
    const size = bHh.length / 3;
    const g3 = 3 * size;
    const inputs = this.alloc(rows * g3);
    const product = new Float64Array(g3);
    for (let t = 0; t < rows; t++) {
      this.matvec(wIh, g3, inSize, x, t * inSize, product);
      for (let j = 0; j < g3; j++) inputs[t * g3 + j] = r(r(product[j]) + bIh[j]);
    }
    let state = this.alloc(size);
    const recurrent = this.alloc(g3);
    const out = this.alloc(rows * size);
    const sigmoid = (v: number) => r(1 / r(1 + r(Math.exp(-v))));
    for (let step = 0; step < rows; step++) {
      const t = reverse ? rows - 1 - step : step;
      this.matvec(wHh, g3, size, state, 0, product);
      for (let j = 0; j < g3; j++) recurrent[j] = r(r(product[j]) + bHh[j]);
      const next = this.alloc(size);
      const o = t * g3;
      for (let j = 0; j < size; j++) {
        const reset = sigmoid(r(inputs[o + j] + recurrent[j]));
        const update = sigmoid(r(inputs[o + size + j] + recurrent[size + j]));
        const candidate = r(Math.tanh(r(inputs[o + 2 * size + j] + r(reset * recurrent[2 * size + j]))));
        next[j] = r(r(r(1 - update) * candidate) + r(update * state[j]));
      }
      state = next;
      out.set(state, t * size);
    }
    return out;
  }

  /** Model.log_probabilities(word).argmax(axis=1) */
  labels(word: string): Int32Array {
    const s = this.settings;
    const r = this.round;
    const ids = Array.from(word, (c) => {
      const id = this.letterIndex.get(c);
      if (id === undefined) throw new Error(`g2p: no letter ${JSON.stringify(c)}`);
      return id;
    });
    const width = s.width;
    const rows = ids.length * s.slots;
    const embed = this.weight('embed__weight');
    const slot = this.weight('slot');
    let x = this.alloc(rows * width);
    for (let l = 0; l < ids.length; l++) {
      for (let k = 0; k < s.slots; k++) {
        const o = (l * s.slots + k) * width;
        for (let c = 0; c < width; c++) x[o + c] = r(embed[ids[l] * width + c] + slot[k * width + c]);
      }
    }
    for (let block = 0; block < s.convs; block++) {
      const normed = this.layerNorm(x, rows, width, this.weight(`norms__${block}__weight`), this.weight(`norms__${block}__bias`));
      const conv = this.conv(normed, rows, width, this.kernels[block], this.weight(`convs__${block}__bias`));
      for (let i = 0; i < x.length; i++) x[i] = r(x[i] + Math.max(conv[i], 0));
    }
    let inSize = width;
    for (let layer = 0; layer < s.layers; layer++) {
      const forward = this.gru(x, rows, inSize, `l${layer}`, false);
      const backward = this.gru(x, rows, inSize, `l${layer}_reverse`, true);
      const size = forward.length / rows;
      x = this.alloc(rows * 2 * size);
      for (let t = 0; t < rows; t++) {
        x.set(forward.subarray(t * size, (t + 1) * size), t * 2 * size);
        x.set(backward.subarray(t * size, (t + 1) * size), t * 2 * size + size);
      }
      inSize = 2 * size;
    }
    const outW = this.weight('out__weight');
    const outB = this.weight('out__bias');
    const classes = outB.length;
    const logits = this.alloc(classes);
    const exps = this.alloc(classes);
    const product = new Float64Array(classes);
    const labels = new Int32Array(rows);
    for (let t = 0; t < rows; t++) {
      let max = -Infinity;
      this.matvec(outW, classes, inSize, x, t * inSize, product);
      for (let j = 0; j < classes; j++) {
        logits[j] = r(r(product[j]) + outB[j]);
        if (logits[j] > max) max = logits[j];
      }
      for (let j = 0; j < classes; j++) {
        logits[j] = r(logits[j] - max);
        exps[j] = r(Math.exp(logits[j]));
      }
      const logSum = r(Math.log(this.sum(exps, 0, classes)));
      let best = 0;
      let bestValue = -Infinity;
      for (let j = 0; j < classes; j++) {
        const v = r(logits[j] - logSum);
        if (v > bestValue) {
          bestValue = v;
          best = j;
        }
      }
      labels[t] = best;
    }
    return labels;
  }

  /** Model.predict: phone codes (phone index | stress << 6). */
  predict(word: string): Phone[] {
    const letters = this.spellable(word);
    if (!letters) return [];
    const out: Phone[] = [];
    let previous = 0;
    for (const label of this.labels(letters)) {
      if (label !== previous && label !== 0) {
        const code = this.labelPhone[label];
        if (code >= 0) out.push(code);
      }
      previous = label;
    }
    return out;
  }
}
