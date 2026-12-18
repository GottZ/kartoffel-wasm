// G2P agreement of the TypeScript model with numpy (lines from tools/g2p_reference.py).
//
//   node test/lib/check-g2p.mjs DATA_DIR G2P_REFERENCE.jsonl [PRECISION...]
//
// Prints, per precision, how many words get other phones than Model.predict in
// Python, and the time per word. Exit code 0 when the default precision has no
// more flips than any other one measured.

import { performance } from 'node:perf_hooks';
import { importFrontend, readFrontendFiles, readJsonLines } from './frontend-harness.mjs';

const [dataDir, referencePath, ...wanted] = process.argv.slice(2);
const precisions = wanted.length ? wanted : ['float32', 'float64', 'float32-sequential'];
const mod = await importFrontend('frontend-g2p');
const files = readFrontendFiles(dataDir);
const rows = readJsonLines(referencePath);
const phoneText = (fe, codes) => codes.map((c) => (c >> 6 === 1 ? 'ˈ' : c >> 6 === 2 ? 'ˌ' : '') + fe.phones[c & 63]).join(' ');

const results = [];
for (const precision of precisions) {
  const frontend = mod.Frontend.load(files, { precision });
  const model = frontend.model;
  const view = { phones: mod.SYMBOLS.slice(17) };
  let flips = 0;
  const examples = [];
  const started = performance.now();
  for (const { word, phones } of rows) {
    const got = phoneText(view, model.predict(word));
    if (got !== phones) {
      flips++;
      if (examples.length < 5) examples.push(`${word}: python ${phones} | ts ${got}`);
    }
  }
  const ms = performance.now() - started;
  results.push({ precision, flips });
  console.log(`${precision}: ${flips} of ${rows.length} words differ (${(100 * flips / rows.length).toFixed(3)} %), ${(ms / rows.length).toFixed(2)} ms per word`);
  for (const e of examples) console.log('   ', e);
}
const best = Math.min(...results.map((r) => r.flips));
const chosen = results.find((r) => r.precision === 'float32');
process.exit(!chosen || chosen.flips <= best ? 0 : 1);
