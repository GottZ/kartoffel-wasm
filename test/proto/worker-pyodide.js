// Prototype (a): the original Python front end, unchanged, in Pyodide.
import { loadPyodide } from './pyodide.mjs';

const t0 = performance.now();
let py;
try {
  py = await loadPyodide({ indexURL: new URL('./', location.href).href, packages: [] });
  const t1 = performance.now();
  await py.loadPackage(new URL('./numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl', location.href).href);
  const t2 = performance.now();
  const zip = await (await fetch('./frontend-py.zip')).arrayBuffer();
  py.unpackArchive(zip, 'zip', { extractDir: '/home/pyodide/fe' });
  const t3 = performance.now();
  py.runPython(`
import sys, json
sys.path.insert(0, '/home/pyodide/fe/src')
from tiny_voca import text as T
T.set_frontend('own')
T.phonemize('Hallo.')
def run(s):
    try:
        p = T.phonemize(s)
        return json.dumps({"ids": list(p.ids), "stress": list(p.stress)})
    except T.NothingToPronounce:
        return json.dumps({"error": "nothing"})
    except ValueError as e:
        m = str(e)
        return json.dumps({"error": "empty" if "must not be empty" in m else "nothing" if "nothing to pronounce" in m else "value:" + m})
`);
  const t4 = performance.now();
  self.postMessage({ type: 'ready', timings: { runtime: t1 - t0, numpy: t2 - t1, unpack: t3 - t2, lexicon: t4 - t3, total: t4 - t0 }, python: py.runPython('import sys; sys.version') });
} catch (error) {
  self.postMessage({ type: 'failed', message: String(error && error.stack || error) });
}
const run = py.globals.get('run');
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'phonemize') {
    const t = performance.now();
    const r = JSON.parse(run(m.text));
    self.postMessage({ id: m.id, ...r, ms: performance.now() - t });
  } else if (m.type === 'batch') {
    const t = performance.now();
    const out = m.texts.map((s) => JSON.parse(run(s)));
    self.postMessage({ id: m.id, results: out, ms: performance.now() - t });
  }
};
