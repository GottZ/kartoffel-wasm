// Parity gate of the TypeScript text front end against the Python original.
//
//   node test/parity-frontend-node.mjs DATA_DIR CORPUS.jsonl REFERENCE.jsonl [--precision P] [--show N]
//
// DATA_DIR holds lexicon.bin, g2p.bin and tables.json (tools/build_frontend_data.py),
// CORPUS.jsonl lines {"id", "text"}, REFERENCE.jsonl lines {"id", "ids", "stress"} or
// {"id", "error"} (tools/reference_frontend.py). Bundles src/frontend with esbuild,
// runs every text and reports each mismatch (ids, stress or error kind). Exit code 0
// only when every text matches.

import { performance } from 'node:perf_hooks';
import { importFrontend, outcome, readFrontendFiles, readJsonLines } from './lib/frontend-harness.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
};
const precision = option('--precision', undefined);
const show = Number(option('--show', '50'));
if (args.length !== 3) {
  console.error('usage: node test/parity-frontend-node.mjs DATA_DIR CORPUS.jsonl REFERENCE.jsonl [--precision P] [--show N]');
  process.exit(2);
}
const [dataDir, corpusPath, referencePath] = args;

const mod = await importFrontend('frontend-parity');
const files = readFrontendFiles(dataDir);
let started = performance.now();
const frontend = mod.Frontend.load(files, precision ? { precision } : {});
const loadMs = performance.now() - started;

const corpus = readJsonLines(corpusPath);
const reference = new Map(readJsonLines(referencePath).map((r) => [r.id, r]));

const excerpt = (text) => JSON.stringify(text.length > 90 ? text.slice(0, 90) + '…' : text);
const symbolsOf = (ids, from, to) => ids.slice(Math.max(0, from), to).map((id) => mod.SYMBOLS[id]).join(' ');
const stressed = (ids, stress, from, to) =>
  ids.slice(Math.max(0, from), to).map((id, k) => (stress[from + k] === 1 ? 'ˈ' : stress[from + k] === 2 ? 'ˌ' : '') + mod.SYMBOLS[id]).join(' ');

let mismatches = 0;
let missing = 0;
const report = [];
started = performance.now();
for (const row of corpus) {
  const want = reference.get(row.id);
  if (!want) {
    missing++;
    report.push(`${row.id}: no reference line`);
    continue;
  }
  let got;
  try {
    got = outcome(frontend, mod, row.text);
  } catch (error) {
    got = { error: `crash:${error && error.stack ? error.stack.split('\n').slice(0, 3).join(' | ') : error}` };
  }
  if (want.error !== undefined || got.error !== undefined) {
    if (want.error !== got.error) {
      mismatches++;
      report.push(`${row.id} ${excerpt(row.text)}\n    expected ${want.error ? 'error ' + want.error : 'tokens'}, got ${got.error ? 'error ' + got.error : 'tokens: ' + symbolsOf(got.ids, 0, 30)}`);
    }
    continue;
  }
  const n = Math.max(want.ids.length, got.ids.length);
  let first = -1;
  for (let i = 0; i < n; i++) {
    if (want.ids[i] !== got.ids[i] || want.stress[i] !== got.stress[i]) {
      first = i;
      break;
    }
  }
  if (first >= 0) {
    mismatches++;
    report.push(`${row.id} ${excerpt(row.text)}\n    first difference at token ${first} (of ${want.ids.length} expected, ${got.ids.length} got)\n` +
      `    expected … ${stressed(want.ids, want.stress, first - 6, first + 10)}\n` +
      `    got      … ${stressed(got.ids, got.stress, first - 6, first + 10)}`);
  }
}
const runMs = performance.now() - started;

for (const line of report.slice(0, show)) console.log(line);
if (report.length > show) console.log(`… ${report.length - show} more`);
console.log(`texts ${corpus.length}, mismatches ${mismatches}, missing references ${missing}`);
console.log(`precision ${frontend.precision ?? precision ?? 'default'}, load ${loadMs.toFixed(1)} ms, phonemize all ${runMs.toFixed(0)} ms (${(runMs / corpus.length).toFixed(2)} ms per text)`);
process.exit(mismatches === 0 && missing === 0 ? 0 : 1);
