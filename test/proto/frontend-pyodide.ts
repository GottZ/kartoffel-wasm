// Prototype (a) of the front end, for measurement only (not shipped): the original Python
// front end (tiny_voca.text + dizione), unchanged, in Pyodide inside the synthesis worker.
// Built into the page by test/proto/build-pyodide.sh in place of src/frontend/index.ts.
//
// Pyodide starts loading when the worker starts, in parallel with the model downloads. The
// "lexicon" asset of this variant is a zip of the upstream src/ directory (Python sources and
// data, 30 MB lexicon.tsv included); numpy comes as the Pyodide wheel next to the page.

const indexURL = new URL('./', self.location.href).href;
const NUMPY = 'numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl';

interface Py {
  loadPackage(url: string): Promise<unknown>;
  unpackArchive(buf: ArrayBuffer, format: string, opts: { extractDir: string }): void;
  runPython(code: string): unknown;
  globals: { get(name: string): (text: string) => string };
}

const pyReady: Promise<Py> = (async () => {
  const mod = await import(/* @vite-ignore */ new URL('./pyodide.mjs', indexURL).href);
  const py = (await mod.loadPyodide({ indexURL, packages: [] })) as Py;
  await py.loadPackage(new URL(NUMPY, indexURL).href);
  return py;
})();

export class FrontendError extends Error {
  constructor(readonly kind: 'empty' | 'nothing', message: string) {
    super(message);
  }
}

export interface Phonemized {
  ids: number[];
  stress: number[];
  symbols: string[];
  unknown: string[];
}

export class Frontend {
  private constructor(private readonly run: (text: string) => string) {}

  static async load(files: { lexicon: Uint8Array }): Promise<Frontend> {
    const py = await pyReady;
    py.unpackArchive(files.lexicon.slice().buffer, 'zip', { extractDir: '/home/pyodide/fe' });
    py.runPython(`
import sys, json
sys.path.insert(0, '/home/pyodide/fe/src')
from tiny_voca import text as T
T.set_frontend('own')
T.phonemize('Hallo.')
def run(s):
    try:
        p = T.phonemize(s)
        return json.dumps({"ids": list(p.ids), "stress": list(p.stress), "unknown": list(p.unknown)})
    except T.NothingToPronounce:
        return json.dumps({"error": "nothing"})
    except ValueError as e:
        return json.dumps({"error": "empty" if "must not be empty" in str(e) else "nothing"})
`);
    return new Frontend(py.globals.get('run'));
  }

  phonemize(text: string): Phonemized {
    const r = JSON.parse(this.run(text));
    if (r.error) throw new FrontendError(r.error, r.error);
    return { ids: r.ids, stress: r.stress, symbols: [], unknown: r.unknown };
  }
}
