// The flow noise of the original: torch.randn(shape, generator=torch.Generator().manual_seed(seed))
// on the CPU, for float32 tensors whose size is a multiple of 16 (here 80 * frames).
//
// torch's CPU generator is a 32-bit Mersenne Twister (mt19937) seeded with the low 32 bits of the
// seed. randn first fills the whole tensor with uniform floats in [0, 1) made from the low 24 bits
// of one 32-bit draw each, then turns every block of 16 into normals with Box-Muller: element j
// and j + 8 of a block share the pair (1 - u[j], u[j + 8]). The transcendental functions differ by
// a few float32 ulps between torch's builds (scalar libm or AVX2 polynomials); this module uses
// double precision and rounds once, so values agree with torch to a few ulps, and the sequence
// for N frames is a prefix of the sequence for more frames.

const N = 624;
const M = 397;

class Mt19937 {
  private readonly mt = new Uint32Array(N);
  private index = N;

  constructor(seed: number) {
    const mt = this.mt;
    mt[0] = seed >>> 0;
    for (let i = 1; i < N; i++) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      // 1812433253 * prev + i in 32-bit arithmetic
      mt[i] = (Math.imul(1812433253, prev) + i) >>> 0;
    }
  }

  next(): number {
    const mt = this.mt;
    if (this.index >= N) {
      for (let k = 0; k < N; k++) {
        const y = (mt[k] & 0x80000000) | (mt[(k + 1) % N] & 0x7fffffff);
        let v = mt[(k + M) % N] ^ (y >>> 1);
        if (y & 1) v ^= 0x9908b0df;
        mt[k] = v >>> 0;
      }
      this.index = 0;
    }
    let y = mt[this.index++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }
}

const TWO_PI = 2 * Math.PI;

/** Standard normal float32 noise, as torch.randn(count) with a generator seeded by `seed`. */
export function torchRandn(seed: number, count: number): Float32Array {
  if (count % 16 !== 0) throw new Error('torchRandn: count must be a multiple of 16');
  const rng = new Mt19937(seed);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = (rng.next() & 0xffffff) / 16777216;
  for (let i = 0; i < count; i += 16) {
    for (let j = 0; j < 8; j++) {
      const u1 = 1 - out[i + j];
      const u2 = out[i + j + 8];
      const radius = Math.sqrt(-2 * Math.log(u1));
      const theta = TWO_PI * u2;
      out[i + j] = radius * Math.cos(theta);
      out[i + j + 8] = radius * Math.sin(theta);
    }
  }
  return out;
}

/** 32-bit seed from user input: integers are taken modulo 2^32, as torch does with the low bits. */
export function seedFromNumber(value: number): number {
  if (!Number.isFinite(value)) return 1234;
  const v = Math.trunc(value);
  return ((v % 4294967296) + 4294967296) % 4294967296;
}
