// Web Worker: loads the runtime, the models and the German front end, and synthesizes speech.
// Nothing leaves the browser: every file comes from the page's own origin, and text and audio stay
// in this worker and the page.
import * as ort from 'onnxruntime-web/wasm';
import { Frontend, FrontendError } from '../frontend/index';
import { splitTokens } from './chunks';
import { seedFromNumber, torchRandn } from './rng';
import type { Asset, Assets, FromWorker, ToWorker } from '../shared/messages';

declare const __ASSETS__: Assets;
declare const __MODEL__: { voices: string[]; emotions: string[]; noiseScale: number; sampleRate: number };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: FromWorker, transfer: Transferable[] = []) => ctx.postMessage(msg, transfer);

const CACHE_NAME = 'kartoffel-assets';

interface Sessions {
  encoder: ort.InferenceSession;
  decoder: ort.InferenceSession;
  flow: ort.InferenceSession;
  vocoder: ort.InferenceSession;
}

let sessions: Sessions | null = null;
let frontend: Frontend | null = null;
let loading: Promise<void> | null = null;
let cancelled = new Set<number>();
let queue: Promise<void> = Promise.resolve();

async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

/** Inflate a .gz asset. If something on the way already inflated it, the bytes are used as they are. */
async function inflate(asset: Asset, bytes: Uint8Array): Promise<Uint8Array> {
  if (!asset.file.endsWith('.gz')) return bytes;
  if (bytes.byteLength === asset.rawSize && !(bytes[0] === 0x1f && bytes[1] === 0x8b)) return bytes;
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  if (out.byteLength !== asset.rawSize) throw new Error(`${asset.file}: ${out.byteLength} bytes after inflating, expected ${asset.rawSize}`);
  return out;
}

/** Fetch one asset with byte progress; a copy goes into Cache Storage (file names carry a content hash). */
async function fetchAsset(asset: Asset, cache: Cache | null, onBytes: (loaded: number, fromCache: boolean) => void): Promise<Uint8Array> {
  const url = new URL(asset.file, ctx.location.href).href;
  if (cache) {
    const hit = await cache.match(url);
    if (hit) {
      const buf = new Uint8Array(await hit.arrayBuffer());
      if (buf.byteLength === asset.size || buf.byteLength === asset.rawSize) {
        onBytes(buf.byteLength, true);
        return inflate(asset, buf);
      }
      await cache.delete(url);
    }
  }
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok || !res.body) throw new Error(`${asset.file}: HTTP ${res.status}`);
  const chunks: Uint8Array[] = [];
  const reader = res.body.getReader();
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onBytes(Math.min(loaded, asset.size), false);
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  // the server may have sent the file with Content-Encoding: gzip, then fetch has inflated it
  if (loaded !== asset.size && loaded !== asset.rawSize) throw new Error(`${asset.file}: ${loaded} of ${asset.size} bytes`);
  if (cache) {
    try {
      await cache.put(url, new Response(out.slice(), { headers: { 'Content-Type': 'application/octet-stream' } }));
    } catch {
      /* quota or private mode: the next visit downloads again */
    }
  }
  return inflate(asset, out);
}

async function pruneCache(cache: Cache | null): Promise<void> {
  if (!cache) return;
  const keep = new Set(Object.values(__ASSETS__).map((a) => new URL(a.file, ctx.location.href).href));
  for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req);
}

function threadCount(requested?: number): number {
  if (!ctx.crossOriginIsolated) return 1;
  const cores = navigator.hardwareConcurrency || 1;
  return Math.max(1, Math.min(requested ?? 4, cores));
}

async function load(requestedThreads?: number): Promise<void> {
  const started = performance.now();
  const cache = await openCache();
  const names = Object.keys(__ASSETS__) as (keyof Assets)[];
  const loaded: Record<string, number> = {};
  const cached: Record<string, boolean> = {};
  const report = () =>
    post({ type: 'progress', files: names.filter((n) => n !== 'ortMjs').map((n) => ({ name: n, loaded: loaded[n] ?? 0, total: __ASSETS__[n].size, cached: !!cached[n] })) });
  const get = (name: keyof Assets) =>
    fetchAsset(__ASSETS__[name], cache, (bytes, hit) => {
      loaded[name] = bytes;
      cached[name] = hit;
      report();
    });
  report();
  const [wasm, enc, dec, flow, voc, lex, g2p, tables] = await Promise.all([
    get('ortWasm'), get('encoder'), get('decoder'), get('flow'), get('vocoder'), get('lexicon'), get('g2p'), get('tables'),
  ]);
  const downloaded = performance.now();

  const threads = threadCount(requestedThreads);
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = { mjs: new URL(__ASSETS__.ortMjs.file, ctx.location.href).href };
  ort.env.wasm.wasmBinary = wasm.buffer as ArrayBuffer;
  ort.env.logLevel = 'error';
  const opts: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const encoder = await ort.InferenceSession.create(enc, opts);
  const decoder = await ort.InferenceSession.create(dec, opts);
  const flowS = await ort.InferenceSession.create(flow, opts);
  const vocoder = await ort.InferenceSession.create(voc, opts);
  sessions = { encoder, decoder, flow: flowS, vocoder };
  const modelsReady = performance.now();

  frontend = await Frontend.load({ lexicon: lex, g2p, tables: JSON.parse(new TextDecoder().decode(tables)) });
  const frontendReady = performance.now();
  await pruneCache(cache);
  post({
    type: 'ready',
    threads,
    crossOriginIsolated: ctx.crossOriginIsolated,
    timings: {
      download: downloaded - started,
      sessions: modelsReady - downloaded,
      frontend: frontendReady - modelsReady,
      total: frontendReady - started,
    },
    fromCache: names.filter((n) => cached[n]),
  });
  // One short sentence through every graph, so the first real request does not pay for the
  // runtime's first-run setup. A request that arrives meanwhile waits in the queue behind it.
  try {
    const ph = frontend.phonemize('Guten Tag.');
    await vocode(await acoustic(ph.ids, ph.stress, { voice: __MODEL__.voices[0], emotion: __MODEL__.emotions[0], scale: 1, seed: 1, steps: 1 }));
  } catch {
    /* only a warm-up */
  }
}

function tensorI64(values: readonly number[], dims: number[]) {
  return new ort.Tensor('int64', BigInt64Array.from(values, (v) => BigInt(v)), dims);
}

interface SpeakParams {
  voice: string;
  emotion: string;
  scale: number;
  seed: number;
  steps: number;
}

const stageMs = { encoder: 0, decoder: 0, flow: 0, vocoder: 0 };

interface Acoustic {
  mel: Float32Array;
  f0: Float32Array;
  uv: Float32Array;
  frames: number;
  durations: number[];
}

async function acoustic(ids: number[], stress: number[], p: SpeakParams): Promise<Acoustic> {
  const s = sessions!;
  const voice = __MODEL__.voices.indexOf(p.voice);
  const emotion = __MODEL__.emotions.indexOf(p.emotion);
  if (voice < 0) throw new Error(`unknown voice ${p.voice}`);
  if (emotion < 0) throw new Error(`unknown emotion ${p.emotion}`);
  const T = ids.length;
  let t = performance.now();
  const enc = await s.encoder.run({
    tokens: tensorI64(ids, [1, T]),
    stress: tensorI64(stress, [1, T]),
    voice: tensorI64([voice], [1]),
    emotion: tensorI64([emotion], [1]),
    emotion_scale: new ort.Tensor('float32', Float32Array.of(p.scale), [1]),
  });
  stageMs.encoder += performance.now() - t;
  t = performance.now();
  const durData = enc.durations.data as BigInt64Array;
  const durations = Array.from(durData, (v) => Number(v));
  const frames = Math.max(1, durations.reduce((a, b) => a + b, 0));
  const noise = torchRandn(seedFromNumber(p.seed), frames * 80);
  const dec = await s.decoder.run({
    h: enc.h,
    style: enc.style,
    durations: enc.durations,
    noise: new ort.Tensor('float32', noise, [1, frames, 80]),
    noise_scale: new ort.Tensor('float32', Float32Array.of(__MODEL__.noiseScale), [1]),
  });
  stageMs.decoder += performance.now() - t;
  t = performance.now();
  let x = dec.x;
  const steps = Math.max(1, Math.min(8, Math.round(p.steps)));
  const dt = new ort.Tensor('float32', Float32Array.of(1 / steps), [1]);
  for (let k = 0; k < steps; k++) {
    const out = await s.flow.run({ x, t: new ort.Tensor('float32', Float32Array.of(k * (1 / steps)), [1]), dt, ac: dec.ac, style: enc.style });
    if (x !== dec.x) x.dispose();
    x = out.x_next;
  }
  stageMs.flow += performance.now() - t;
  const xd = x.data as Float32Array;
  const mel = new Float32Array(xd.length);
  for (let i = 0; i < xd.length; i++) mel[i] = Math.fround(xd[i] * 5) - 5;
  const result = { mel, f0: (dec.f0.data as Float32Array).slice(), uv: (dec.uv.data as Float32Array).slice(), frames, durations };
  for (const t of [...Object.values(enc), ...Object.values(dec), x]) t.dispose?.();
  return result;
}

async function vocode(a: Acoustic): Promise<Float32Array> {
  const t = performance.now();
  const out = await sessions!.vocoder.run({
    mel: new ort.Tensor('float32', a.mel, [1, a.frames, 80]),
    f0: new ort.Tensor('float32', a.f0, [1, a.frames]),
    uv: new ort.Tensor('float32', a.uv, [1, a.frames]),
  });
  const wave = (out.wave.data as Float32Array).slice();
  out.wave.dispose();
  stageMs.vocoder += performance.now() - t;
  // synthesize(normalize=True): peak at 0.92
  let peak = 0;
  for (let i = 0; i < wave.length; i++) peak = Math.max(peak, Math.abs(wave[i]));
  if (peak > 1e-6) {
    const gain = Math.fround(0.92 / peak);
    for (let i = 0; i < wave.length; i++) wave[i] = wave[i] * gain;
  }
  return wave;
}

async function speak(id: number, text: string, p: SpeakParams): Promise<void> {
  const t0 = performance.now();
  let ph;
  try {
    ph = frontend!.phonemize(text);
  } catch (error) {
    if (error instanceof FrontendError) {
      post({ type: 'error', id, kind: error.kind, message: error.message });
      return;
    }
    throw error;
  }
  const pieces = splitTokens(ph.ids, ph.stress);
  const tFront = performance.now() - t0;
  post({ type: 'start', id, pieces: pieces.length, tokens: ph.ids.length, frontendMs: tFront, unknown: ph.unknown });
  let audioSeconds = 0;
  let computeMs = tFront;
  for (let i = 0; i < pieces.length; i++) {
    // onnxruntime's run() settles through microtasks only; without a macrotask turn here a
    // 'stop' message would wait in the event queue until every piece is done
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (cancelled.has(id)) break;
    const t1 = performance.now();
    const a = await acoustic(pieces[i].ids, pieces[i].stress, p);
    const wave = await vocode(a);
    const ms = performance.now() - t1;
    computeMs += ms;
    const seconds = wave.length / __MODEL__.sampleRate;
    audioSeconds += seconds;
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (cancelled.has(id)) break;
    post({ type: 'audio', id, index: i, samples: wave, seconds, computeMs: ms, frames: a.frames }, [wave.buffer]);
  }
  const stopped = cancelled.has(id);
  cancelled.delete(id);
  post({ type: 'done', id, audioSeconds, computeMs, stopped, stages: { ...stageMs } });
}

ctx.onmessage = (event: MessageEvent<ToWorker>) => {
  const msg = event.data;
  if (msg.type === 'stop') {
    cancelled.add(msg.id);
    return;
  }
  queue = queue.then(async () => {
    try {
      if (msg.type === 'load') {
        loading ??= load(msg.threads);
        await loading;
      } else if (msg.type === 'speak') {
        await loading;
        await speak(msg.id, msg.text, msg);
      } else if (msg.type === 'phonemize') {
        await loading;
        try {
          const ph = frontend!.phonemize(msg.text);
          post({ type: 'phonemized', id: msg.id, ids: ph.ids, stress: ph.stress });
        } catch (error) {
          post({ type: 'phonemized', id: msg.id, error: error instanceof FrontendError ? error.kind : String(error) });
        }
      } else if (msg.type === 'acoustic') {
        await loading;
        const t1 = performance.now();
        const a = await acoustic(msg.ids, msg.stress, msg);
        const wave = await vocode(a);
        post({ type: 'acoustic', id: msg.id, mel: a.mel, f0: a.f0, uv: a.uv, durations: a.durations, wave, ms: performance.now() - t1 },
          [a.mel.buffer, a.f0.buffer, a.uv.buffer, wave.buffer]);
      }
    } catch (error) {
      post({ type: 'error', id: 'id' in msg ? msg.id : -1, kind: 'internal', message: error instanceof Error ? error.message : String(error) });
    }
  });
};
