// The page: settings, playback, WAV export and the drawn sound track. All computing happens in
// the worker; this file only moves messages, audio buffers and numbers.
import type { FileProgress, FromWorker, ToWorker, Voice } from '../shared/messages';
import { EXAMPLES, EMOTION_NAMES } from './examples';
import { encodeWav } from './wav';

declare const __WORKER__: string;
declare const __MODEL__: { voices: string[]; usableVoices: string[]; emotions: string[]; sampleRate: number };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const text = $<HTMLTextAreaElement>('text');
const voiceSel = $<HTMLSelectElement>('voice');
const emotionBox = $<HTMLDivElement>('emotions');
const scale = $<HTMLInputElement>('scale');
const scaleOut = $<HTMLOutputElement>('scale-out');
const seedIn = $<HTMLInputElement>('seed');
const stepsIn = $<HTMLInputElement>('steps');
const speakBtn = $<HTMLButtonElement>('speak');
const stopBtn = $<HTMLButtonElement>('stop');
const saveBtn = $<HTMLButtonElement>('save');
const statusEl = $<HTMLParagraphElement>('status');
const figures = $<HTMLDListElement>('figures');
const trackBox = $<HTMLDivElement>('track-box');
const canvas = $<HTMLCanvasElement>('track');

const SR = __MODEL__.sampleRate;
const numberDe = (v: number, digits = 1) => v.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const mb = (bytes: number) => numberDe(bytes / 1e6, 1) + ' MB';

function setStatus(message: string, error = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle('error', error);
}

// ---------------------------------------------------------------- controls

function buildVoices() {
  const groups = new Map<string, string[]>();
  for (const v of __MODEL__.usableVoices) {
    const key = v[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(v);
  }
  for (const [key, list] of groups) {
    const og = document.createElement('optgroup');
    og.label = `${key}: ${list[0]} bis ${list[list.length - 1]}`;
    for (const v of list) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = v;
      og.append(o);
    }
    voiceSel.append(og);
  }
  // the original's default voice, and one on which the emotions are easy to hear (f01, the first in the
  // list, answers them least of all voices but one: README, Known limits)
  voiceSel.value = 'm10';
}

function buildEmotions() {
  __MODEL__.emotions.forEach((e, i) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'emotion';
    input.value = e;
    input.checked = e === 'excited';
    if (i === 0) input.id = 'emotion-first';
    const span = document.createElement('span');
    span.textContent = EMOTION_NAMES[e] ?? e;
    label.append(input, span);
    emotionBox.append(label);
  });
}

function buildExamples() {
  const list = $<HTMLUListElement>('examples');
  for (const ex of EXAMPLES) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'example';
    const t = document.createElement('span');
    t.className = 'example-text';
    t.textContent = ex.text;
    const v = document.createElement('span');
    v.className = 'example-voice';
    v.textContent = `${ex.voice}, ${EMOTION_NAMES[ex.emotion]}`;
    b.append(t, v);
    b.addEventListener('click', () => {
      text.value = ex.text;
      voiceSel.value = ex.voice;
      setEmotion(ex.emotion);
      scale.value = String(ex.scale);
      showScale();
      if (ready) void speak();
      else text.focus();
    });
    li.append(b);
    list.append(li);
  }
}

function setEmotion(e: string) {
  for (const input of emotionBox.querySelectorAll<HTMLInputElement>('input')) input.checked = input.value === e;
}

function currentEmotion(): string {
  return emotionBox.querySelector<HTMLInputElement>('input:checked')?.value ?? 'neutral';
}

function showScale() {
  scaleOut.textContent = numberDe(Number(scale.value), 2).replace(/0$/, '');
}

function settings(): Voice {
  const seed = Number(seedIn.value);
  const steps = Number(stepsIn.value);
  return {
    voice: voiceSel.value,
    emotion: currentEmotion(),
    scale: Number(scale.value),
    seed: Number.isFinite(seed) ? Math.trunc(seed) : 1234,
    steps: Number.isFinite(steps) ? Math.max(1, Math.min(8, Math.round(steps))) : 1,
  };
}

// ---------------------------------------------------------------- worker

const params = new URLSearchParams(location.search);
const worker = new Worker(__WORKER__, { type: 'module' });
let ready = false;
let readyInfo: Extract<FromWorker, { type: 'ready' }> | null = null;
let readyResolve: (v: Extract<FromWorker, { type: 'ready' }>) => void;
const readyPromise = new Promise<Extract<FromWorker, { type: 'ready' }>>((r) => (readyResolve = r));
const pending = new Map<number, (msg: FromWorker) => void>();
let nextId = 1;

function send(msg: ToWorker) {
  worker.postMessage(msg);
}

const GROUPS: Record<string, string[]> = {
  model: ['encoder', 'decoder', 'flow', 'vocoder'],
  runtime: ['ortWasm'],
  lexicon: ['lexicon', 'g2p', 'tables'],
};

function showProgress(files: FileProgress[]) {
  for (const [group, names] of Object.entries(GROUPS)) {
    const fs = files.filter((f) => names.includes(f.name));
    const loaded = fs.reduce((a, f) => a + f.loaded, 0);
    const total = fs.reduce((a, f) => a + f.total, 0);
    const bar = $<HTMLProgressElement>(`p-${group}`);
    bar.max = total || 1;
    bar.value = loaded;
    const cached = fs.length > 0 && fs.every((f) => f.cached);
    $<HTMLSpanElement>(`b-${group}`).textContent = cached ? `${mb(total)} aus dem Speicher` : `${mb(loaded)} von ${mb(total)}`;
  }
}

worker.onmessage = (event: MessageEvent<FromWorker>) => {
  const msg = event.data;
  if (msg.type === 'progress') {
    showProgress(msg.files);
    return;
  }
  if (msg.type === 'ready') {
    ready = true;
    readyInfo = msg;
    speakBtn.disabled = false;
    const secs = numberDe(msg.timings.total / 1000, 1);
    setStatus(`Bereit nach ${secs} s, rechnet mit ${msg.threads} ${msg.threads === 1 ? 'Thread' : 'Threads'}.`);
    $<HTMLParagraphElement>('load-note').textContent = msg.fromCache.length
      ? 'Die Dateien kamen aus dem Speicher deines Browsers.'
      : 'Die Dateien liegen jetzt im Speicher deines Browsers; der nächste Besuch lädt nichts erneut herunter.';
    readyResolve(msg);
    return;
  }
  if ('id' in msg && pending.has(msg.id)) pending.get(msg.id)!(msg);
  else if (msg.type === 'error') setStatus(`Fehler: ${msg.message}`, true);
};
worker.onerror = (event) => setStatus(`Der Rechen-Worker ist abgestürzt: ${event.message}`, true);

const threadsParam = params.get('threads');
send({ type: 'load', threads: threadsParam ? Number(threadsParam) : undefined });

// ---------------------------------------------------------------- playback

let audioCtx: AudioContext | null = null;
let sources: AudioBufferSourceNode[] = [];
let nextTime = 0;
let pieces: Float32Array[] = [];
let starts: number[] = [];
let current = 0;
let lastName = 'kartoffel';
let drawing = 0;

function ensureAudio(): AudioContext {
  if (!audioCtx) {
    try {
      audioCtx = new AudioContext({ sampleRate: SR, latencyHint: 'playback' });
    } catch {
      audioCtx = new AudioContext();
    }
  }
  void audioCtx.resume();
  return audioCtx;
}

function schedule(samples: Float32Array) {
  const ac = audioCtx!;
  const buf = ac.createBuffer(1, samples.length, SR);
  buf.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
  const src = ac.createBufferSource();
  src.buffer = buf;
  src.connect(ac.destination);
  const at = Math.max(nextTime, ac.currentTime + 0.05);
  starts.push(at);
  src.start(at);
  nextTime = at + buf.duration;
  sources.push(src);
  src.onended = () => {
    sources = sources.filter((s) => s !== src);
    if (sources.length === 0 && current === 0) stopBtn.disabled = true;
  };
}

function stopAudio() {
  for (const s of sources) {
    try { s.stop(); } catch { /* already stopped */ }
  }
  sources = [];
  starts = [];
  nextTime = 0;
}

// ---------------------------------------------------------------- sound track

function draw() {
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const g = canvas.getContext('2d')!;
  g.clearRect(0, 0, w, h);
  const total = pieces.reduce((a, p) => a + p.length, 0);
  if (!total) return;
  const style = getComputedStyle(document.documentElement);
  const wave = style.getPropertyValue('--wave').trim();
  const done = style.getPropertyValue('--wave-done').trim();
  const gap = Math.round(4 * dpr);
  const usable = w - gap * (pieces.length - 1);
  const now = audioCtx ? audioCtx.currentTime : 0;
  let x0 = 0;
  const mid = h / 2;
  pieces.forEach((p, k) => {
    const played = k < starts.length ? Math.max(0, (now - starts[k]) * SR) : 0;
    const pw = Math.max(1, Math.round((p.length / total) * usable));
    const per = p.length / pw;
    for (let x = 0; x < pw; x++) {
      let lo = 0;
      let hi = 0;
      const a = Math.floor(x * per);
      const b = Math.min(p.length, Math.floor((x + 1) * per));
      for (let i = a; i < b; i++) {
        const v = p[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      g.fillStyle = a < played ? done : wave;
      const top = mid - hi * (mid - 2);
      const bottom = mid - lo * (mid - 2);
      g.fillRect(x0 + x, top, 1, Math.max(1, bottom - top));
    }
    x0 += pw + gap;
  });
}

function animate() {
  cancelAnimationFrame(drawing);
  const step = () => {
    draw();
    if (sources.length) drawing = requestAnimationFrame(step);
  };
  drawing = requestAnimationFrame(step);
}

new ResizeObserver(() => draw()).observe(canvas);

// ---------------------------------------------------------------- speaking

interface Result {
  pieces: Float32Array[];
  audioSeconds: number;
  computeMs: number;
  firstAudioMs: number;
  stopped: boolean;
  unknown: string[];
  stages?: Record<string, number>;
}

function run(textValue: string, v: Voice, onAudio?: (samples: Float32Array) => void): Promise<Result> {
  const id = nextId++;
  current = id;
  const t0 = performance.now();
  const out: Result = { pieces: [], audioSeconds: 0, computeMs: 0, firstAudioMs: -1, stopped: false, unknown: [] };
  return new Promise((resolve, reject) => {
    pending.set(id, (msg) => {
      if (msg.type === 'start') out.unknown = msg.unknown;
      else if (msg.type === 'audio') {
        if (out.firstAudioMs < 0) out.firstAudioMs = performance.now() - t0;
        out.pieces.push(msg.samples);
        onAudio?.(msg.samples);
      } else if (msg.type === 'done') {
        pending.delete(id);
        out.audioSeconds = msg.audioSeconds;
        out.computeMs = msg.computeMs;
        out.stopped = msg.stopped;
        out.stages = msg.stages;
        resolve(out);
      } else if (msg.type === 'error') {
        pending.delete(id);
        reject(Object.assign(new Error(msg.message), { kind: msg.kind }));
      }
    });
    send({ type: 'speak', id, text: textValue, ...v });
  });
}

let generation = 0;
let halted = 0;

async function speak() {
  if (!ready) return;
  const value = text.value;
  if (!value.trim()) {
    setStatus('Schreib erst etwas in das Textfeld.', true);
    text.focus();
    return;
  }
  if (current) stop();
  // a newer request takes over the page; the older one only finishes in the worker
  const mine = ++generation;
  const latest = () => mine === generation;
  const v = settings();
  ensureAudio();
  stopAudio();
  pieces = [];
  starts = [];
  trackBox.classList.add('has-audio');
  draw();
  speakBtn.disabled = true;
  stopBtn.disabled = false;
  saveBtn.disabled = true;
  setStatus('Rechnet …');
  lastName = `kartoffel-${v.voice}-${v.emotion}`;
  try {
    const result = await run(value, v, (samples) => {
      if (!latest() || halted === mine) return;
      pieces.push(samples);
      schedule(samples);
      saveBtn.disabled = false;
      animate();
      setStatus(pieces.length === 1 ? 'Spricht …' : `Spricht, Abschnitt ${pieces.length} ist fertig …`);
    });
    if (!latest()) return;
    current = 0;
    figures.hidden = false;
    $('fig-first').textContent = result.firstAudioMs >= 0 ? `${numberDe(result.firstAudioMs / 1000, 2)} s` : '–';
    $('fig-compute').textContent = `${numberDe(result.computeMs / 1000, 2)} s`;
    $('fig-audio').textContent = `${numberDe(result.audioSeconds, 1)} s`;
    $('fig-rtf').textContent = result.computeMs > 0 ? `${numberDe(result.audioSeconds / (result.computeMs / 1000), 1)}-fach` : '–';
    if (result.stopped) setStatus('Angehalten.');
    else {
      const unknown = result.unknown.length ? ` Unbekannte Laute: ${result.unknown.join(' ')}.` : '';
      setStatus(`Fertig: ${result.pieces.length} ${result.pieces.length === 1 ? 'Abschnitt' : 'Abschnitte'}.${unknown}`);
    }
    if (!sources.length) stopBtn.disabled = true;
  } catch (error) {
    if (!latest()) return;
    current = 0;
    stopBtn.disabled = true;
    const kind = (error as { kind?: string }).kind;
    if (kind === 'empty') setStatus('Schreib erst etwas in das Textfeld.', true);
    else if (kind === 'nothing') setStatus('In diesem Text ist nichts zum Aussprechen: keine Wörter, Zahlen oder Buchstaben.', true);
    else setStatus(`Fehler beim Rechnen: ${(error as Error).message}`, true);
  } finally {
    if (latest()) speakBtn.disabled = false;
  }
}

function stop() {
  if (current) send({ type: 'stop', id: current });
  halted = generation;
  stopAudio();
  draw();
  stopBtn.disabled = true;
  // the worker finishes the piece it is in; a new request need not wait for that (speak() takes over)
  speakBtn.disabled = false;
}

function save() {
  if (!pieces.length) return;
  const blob = encodeWav(pieces, SR);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${lastName}.wav`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

$('desk').addEventListener('submit', (event) => {
  event.preventDefault();
  void speak();
});
stopBtn.addEventListener('click', () => {
  stop();
  setStatus('Angehalten.');
});
saveBtn.addEventListener('click', save);
scale.addEventListener('input', showScale);
text.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    void speak();
  }
});

buildVoices();
buildEmotions();
buildExamples();
showScale();

// Hooks for the automated tests (test/*.cjs); the page itself does not use them.
(window as unknown as { kartoffel: unknown }).kartoffel = {
  ready: () => readyPromise.then(() => readyInfo),
  phonemize: (value: string) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, (msg) => {
        pending.delete(id);
        resolve(msg);
      });
      send({ type: 'phonemize', id, text: value });
    }),
  synthesize: async (value: string, v: Partial<Voice>) => {
    await readyPromise;
    const r = await run(value, { voice: 'f01', emotion: 'neutral', scale: 1, seed: 1234, steps: 1, ...v });
    current = 0;
    return { ...r, pieces: r.pieces.map((p) => Array.from(p)) };
  },
  acoustic: (ids: number[], stress: number[], v: Partial<Voice>) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, (msg) => {
        pending.delete(id);
        if (msg.type === 'acoustic') resolve({ ...msg, mel: Array.from(msg.mel), f0: Array.from(msg.f0), uv: Array.from(msg.uv), wave: Array.from(msg.wave) });
        else resolve(msg);
      });
      send({ type: 'acoustic', id, ids, stress, voice: 'f01', emotion: 'neutral', scale: 1, seed: 1234, steps: 1, ...v });
    }),
  wav: () => (pieces.length ? encodeWav(pieces, SR).arrayBuffer().then((b) => Array.from(new Uint8Array(b))) : null),
  state: () => ({
    pieces: pieces.length,
    samples: pieces.reduce((a, p) => a + p.length, 0),
    playing: sources.length,
    computing: current !== 0,
    status: statusEl.textContent,
    speakDisabled: speakBtn.disabled,
    stopDisabled: stopBtn.disabled,
    saveDisabled: saveBtn.disabled,
  }),
};
