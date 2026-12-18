// Measurement page for the two front-end prototypes: loads the worker given in worker.json and
// exposes window.proto for test/measure-frontend.cjs.
const conf = await (await fetch('./worker.json')).json();
const worker = new Worker(conf.worker, { type: 'module' });
const waiting = new Map();
let next = 1;
let readyResolve;
const ready = new Promise((r) => (readyResolve = r));
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'ready') {
    document.getElementById('state').textContent = 'bereit';
    readyResolve(m);
  } else if (m.type === 'failed') {
    document.getElementById('state').textContent = 'Fehler: ' + m.message;
    readyResolve(m);
  } else if (waiting.has(m.id)) {
    waiting.get(m.id)(m);
    waiting.delete(m.id);
  }
};
const call = (msg) => new Promise((r) => { const id = next++; waiting.set(id, r); worker.postMessage({ ...msg, id }); });
window.proto = {
  ready: () => ready,
  phonemize: (text) => call({ type: 'phonemize', text }),
  batch: (texts) => call({ type: 'batch', texts }),
};
