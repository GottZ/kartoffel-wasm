// Web Worker: loads the runtime, the models and the German front end, and synthesizes speech.
// Nothing leaves the browser: every file comes from the page's own origin, and text and audio stay
// in this worker and the page.
import * as ort from 'onnxruntime-web/wasm';
import { Frontend, FrontendError } from '../frontend/index';
import { splitTokens } from './chunks';
import { seedFromNumber, torchRandn } from './rng';
import type { Asset, Assets, FromWorker, ModelId, ModelInfo, SharedAsset, ToWorker, Voice } from '../shared/messages';

declare const __ASSETS__: Assets;
declare const __MODELS__: { nano: ModelInfo; 'v0.6': ModelInfo & { noiseScale: number } };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: FromWorker, transfer: Transferable[] = []) => ctx.postMessage(msg, transfer);

const CACHE_NAME = 'kartoffel-assets';

type Sessions<M extends ModelId> = Record<keyof Assets['models'][M], ort.InferenceSession>;
type Loaded = { id: 'nano'; sessions: Sessions<'nano'> } | { id: 'v0.6'; sessions: Sessions<'v0.6'> };

let model: Loaded | null = null;
/** the newest request for a model; older ones that wait are skipped, one that downloads is aborted */
let newest = 0;
let download: AbortController | null = null;
let frontend: Frontend | null = null;
let threads = 0;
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
async function fetchAsset(asset: Asset, cache: Cache | null, signal: AbortSignal, onBytes: (loaded: number, fromCache: boolean) => void): Promise<Uint8Array> {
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
  const res = await fetch(url, { credentials: 'same-origin', signal });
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
  // files of every model stay, so switching back downloads nothing
  const all = [__ASSETS__.shared, ...Object.values(__ASSETS__.models)].flatMap((group) => Object.values(group) as Asset[]);
  const keep = new Set(all.map((a) => new URL(a.file, ctx.location.href).href));
  for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req);
}

function threadCount(requested?: number): number {
  if (!ctx.crossOriginIsolated) return 1;
  const cores = navigator.hardwareConcurrency || 1;
  return Math.max(1, Math.min(requested ?? 4, cores));
}

const SESSION_OPTIONS: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };

async function createSessions(files: Record<string, Uint8Array>): Promise<Record<string, ort.InferenceSession>> {
  const out: Record<string, ort.InferenceSession> = {};
  try {
    for (const [name, bytes] of Object.entries(files)) out[name] = await ort.InferenceSession.create(bytes, SESSION_OPTIONS);
  } catch (error) {
    await releaseAll(out);
    throw error;
  }
  return out;
}

async function releaseAll(sessions: Record<string, ort.InferenceSession>): Promise<void> {
  for (const s of Object.values(sessions)) await s.release();
}

/** Load a model, and before the first one the runtime and the front end. */
async function load(request: number, id: ModelId, requestedThreads?: number): Promise<void> {
  if (request !== newest) return;
  const { signal } = (download = new AbortController());
  const started = performance.now();
  const cache = await openCache();
  const first = frontend === null;
  const assets: Record<string, Asset> = { ...__ASSETS__.shared, ...__ASSETS__.models[id] };
  const shared = Object.keys(__ASSETS__.shared) as SharedAsset[];
  const names = Object.keys(assets).filter((n) => n !== 'ortMjs');
  const loaded: Record<string, number> = {};
  const cached: Record<string, boolean> = {};
  // what is here already: runtime and front end after the first model, the model if it is the current one
  const needed = names.filter((n) => (shared.includes(n as SharedAsset) ? first : model?.id !== id));
  for (const n of names) if (!needed.includes(n)) [loaded[n], cached[n]] = [assets[n].size, true];
  const report = () =>
    post({ type: 'progress', files: names.map((n) => ({ name: n, loaded: loaded[n] ?? 0, total: assets[n].size, cached: !!cached[n] })) });
  const get = (name: string) =>
    fetchAsset(assets[name], cache, signal, (bytes, hit) => {
      loaded[name] = bytes;
      cached[name] = hit;
      report();
    });
  report();
  const files: Record<string, Uint8Array> = {};
  await Promise.all(needed.map(async (n) => { files[n] = await get(n); }));
  if (request !== newest) return;
  const downloaded = performance.now();

  if (first) {
    threads = threadCount(requestedThreads);
    ort.env.wasm.numThreads = threads;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = { mjs: new URL(__ASSETS__.shared.ortMjs.file, ctx.location.href).href };
    ort.env.wasm.wasmBinary = files.ortWasm.buffer as ArrayBuffer;
    ort.env.logLevel = 'error';
  }
  if (model?.id !== id) {
    // the old model goes before the new one comes: both at once would not fit on a small device
    const old = model;
    model = null;
    if (old) await releaseAll(old.sessions);
    for (const k of Object.keys(stageMs)) delete stageMs[k];
    const graphs = Object.fromEntries(Object.keys(__ASSETS__.models[id]).map((n) => [n, files[n]]));
    model = { id, sessions: await createSessions(graphs) } as Loaded;
  }
  const modelsReady = performance.now();

  frontend ??= await Frontend.load({ lexicon: files.lexicon, g2p: files.g2p, tables: JSON.parse(new TextDecoder().decode(files.tables)) });
  const frontendReady = performance.now();
  await pruneCache(cache);
  post({
    type: 'ready',
    request,
    model: id,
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
    const { voices, emotions } = __MODELS__[id];
    await vocode(await acoustic(ph.ids, ph.stress, { voice: voices[0], emotion: emotions[0], scale: 1, seed: 1, steps: 1 }));
  } catch {
    /* only a warm-up */
  }
}

function tensorI64(values: readonly number[], dims: number[]) {
  return new ort.Tensor('int64', BigInt64Array.from(values, (v) => BigInt(v)), dims);
}

const stageMs: Record<string, number> = {};

async function timed<T>(stage: string, work: () => Promise<T>): Promise<T> {
  const t = performance.now();
  const result = await work();
  stageMs[stage] = (stageMs[stage] ?? 0) + performance.now() - t;
  return result;
}

interface Acoustic {
  mel: Float32Array;
  f0: Float32Array;
  uv: Float32Array;
  frames: number;
  durations: number[];
}

const f32 = (value: number) => new ort.Tensor('float32', Float32Array.of(value), [1]);

async function acoustic(ids: number[], stress: number[], p: Voice): Promise<Acoustic> {
  if (!model) throw new Error('no model loaded');
  const { voices, emotions } = __MODELS__[model.id];
  const voice = voices.indexOf(p.voice);
  const emotion = emotions.indexOf(p.emotion);
  if (voice < 0) throw new Error(`unknown voice ${p.voice}`);
  if (emotion < 0) throw new Error(`unknown emotion ${p.emotion}`);
  return model.id === 'nano'
    ? acousticNano(model.sessions, ids, stress, voice, emotion, p)
    : acousticV06(model.sessions, ids, stress, voice, emotion, p);
}

/** Kartoffel-TinyVoca-Nano: one graph from tokens to mel. It draws its own noise, so there is no seed. */
async function acousticNano(s: Sessions<'nano'>, ids: number[], stress: number[], voice: number, emotion: number, p: Voice): Promise<Acoustic> {
  const T = ids.length;
  const out = await timed('acoustic', () => s.acoustic.run({
    tokens: tensorI64(ids, [1, T]),
    stress: tensorI64(stress, [1, T]),
    speaker: tensorI64([voice], [1]),
    emotion: tensorI64([emotion], [1]),
    strength: f32(p.scale),
    speed: f32(1),
    noise_scale: f32(p.noise ?? 1),
  }));
  const f0 = (out.f0.data as Float32Array).slice();
  const result = {
    mel: (out.mel.data as Float32Array).slice(),
    f0,
    uv: (out.uv.data as Float32Array).slice(),
    frames: f0.length,
    durations: Array.from(out.durations.data as BigInt64Array, (v) => Number(v)),
  };
  for (const t of Object.values(out)) t.dispose?.();
  return result;
}

/** Kartoffel-TinyVoca-v0.6: tokens to durations, durations to the start of the flow, the flow's steps. */
async function acousticV06(s: Sessions<'v0.6'>, ids: number[], stress: number[], voice: number, emotion: number, p: Voice): Promise<Acoustic> {
  const T = ids.length;
  const enc = await timed('encoder', () => s.encoder.run({
    tokens: tensorI64(ids, [1, T]),
    stress: tensorI64(stress, [1, T]),
    voice: tensorI64([voice], [1]),
    emotion: tensorI64([emotion], [1]),
    emotion_scale: f32(p.scale),
  }));
  const durations = Array.from(enc.durations.data as BigInt64Array, (v) => Number(v));
  const frames = Math.max(1, durations.reduce((a, b) => a + b, 0));
  const dec = await timed('decoder', () => s.decoder.run({
    h: enc.h,
    style: enc.style,
    durations: enc.durations,
    noise: new ort.Tensor('float32', torchRandn(seedFromNumber(p.seed), frames * 80), [1, frames, 80]),
    noise_scale: f32(__MODELS__['v0.6'].noiseScale),
  }));
  let x = dec.x;
  const steps = Math.max(1, Math.min(8, Math.round(p.steps)));
  const dt = f32(1 / steps);
  await timed('flow', async () => {
    for (let k = 0; k < steps; k++) {
      const out = await s.flow.run({ x, t: f32(k * (1 / steps)), dt, ac: dec.ac, style: enc.style });
      if (x !== dec.x) x.dispose();
      x = out.x_next;
    }
  });
  const xd = x.data as Float32Array;
  const mel = new Float32Array(xd.length);
  for (let i = 0; i < xd.length; i++) mel[i] = Math.fround(xd[i] * 5) - 5;
  const result = { mel, f0: (dec.f0.data as Float32Array).slice(), uv: (dec.uv.data as Float32Array).slice(), frames, durations };
  for (const t of [...Object.values(enc), ...Object.values(dec), x]) t.dispose?.();
  return result;
}

/** synthesize(fade_out_ms=10): the last 10 ms fade out along half a cosine, so the end does not click. */
function fadeOut(wave: Float32Array, sampleRate: number): void {
  const n = Math.min(wave.length, Math.round(sampleRate * 0.01));
  for (let i = 0; n > 1 && i < n; i++) wave[wave.length - n + i] *= 0.5 * (1 + Math.cos((Math.PI * i) / (n - 1)));
}

async function vocode(a: Acoustic): Promise<Float32Array> {
  const { id, sessions } = model!;
  const out = await timed('vocoder', () => sessions.vocoder.run({
    mel: new ort.Tensor('float32', a.mel, [1, a.frames, 80]),
    f0: new ort.Tensor('float32', a.f0, [1, a.frames]),
    uv: new ort.Tensor('float32', a.uv, [1, a.frames]),
  }));
  const wave = (out.wave.data as Float32Array).slice();
  out.wave.dispose();
  if (id === 'nano') fadeOut(wave, __MODELS__.nano.sampleRate);
  // synthesize(normalize=True): peak at 0.92
  let peak = 0;
  for (let i = 0; i < wave.length; i++) peak = Math.max(peak, Math.abs(wave[i]));
  if (peak > 1e-6) {
    const gain = Math.fround(0.92 / peak);
    for (let i = 0; i < wave.length; i++) wave[i] = wave[i] * gain;
  }
  return wave;
}

async function speak(id: number, text: string, p: Voice): Promise<void> {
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
    const seconds = wave.length / __MODELS__[model!.id].sampleRate;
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
  if (msg.type === 'load') {
    newest = msg.request;
    download?.abort();
  }
  queue = queue.then(async () => {
    try {
      if (msg.type === 'load') {
        try {
          await load(msg.request, msg.model, msg.threads);
        } catch (error) {
          if (msg.request !== newest) return; // aborted, the next one is already waiting
          post({ type: 'load-error', request: msg.request, current: frontend && model ? model.id : null, message: error instanceof Error ? error.message : String(error) });
        }
      } else if (msg.type === 'speak') {
        await speak(msg.id, msg.text, msg);
      } else if (msg.type === 'phonemize') {
        try {
          const ph = frontend!.phonemize(msg.text);
          post({ type: 'phonemized', id: msg.id, ids: ph.ids, stress: ph.stress });
        } catch (error) {
          post({ type: 'phonemized', id: msg.id, error: error instanceof FrontendError ? error.kind : String(error) });
        }
      } else if (msg.type === 'acoustic') {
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
