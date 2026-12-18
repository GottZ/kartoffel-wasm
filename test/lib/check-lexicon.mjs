// Looks up every entry of the upstream lexicon.tsv through the TypeScript reader of
// lexicon.bin and compares the phones; also probes keys that are not in it.
//
//   node test/lib/check-lexicon.mjs DATA_DIR UPSTREAM_LEXICON_TSV

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { ROOT } from './frontend-harness.mjs';

const [dataDir, tsvPath] = process.argv.slice(2);
const outfile = join(ROOT, '.work', 'build', 'lexicon-check.mjs');
await build({
  stdin: {
    contents: "export { Lexicon } from './lexicon.ts'; export { fromText, PHONES } from './symbols.ts';",
    resolveDir: join(ROOT, 'src', 'frontend'),
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', outfile, logLevel: 'warning',
});
const { Lexicon, fromText } = await import(pathToFileURL(outfile).href);
const space = (cp) => cp === 0x20 || (cp >= 9 && cp <= 13) || (cp >= 0x1c && cp <= 0x1f);

let started = performance.now();
const lexicon = new Lexicon(new Uint8Array(readFileSync(join(dataDir, 'lexicon.bin'))));
const loadMs = performance.now() - started;
const entries = new Map();
for (const line of readFileSync(tsvPath, 'utf8').split(/\r?\n/)) {
  if (!line) continue;
  const tab = line.indexOf('\t');
  entries.set(line.slice(0, tab), line.slice(tab + 1));
}
let errors = 0;
started = performance.now();
for (const [key, text] of entries) {
  const got = lexicon.get(key);
  const want = fromText(text, space);
  if (!got || got.length !== want.length || got.some((c, i) => c !== want[i])) {
    if (errors++ < 10) console.log(`lookup ${JSON.stringify(key)} differs`);
  }
}
const lookupMs = performance.now() - started;
let probes = 0;
for (const key of entries.keys()) {
  for (const probe of [key + 'x', key.slice(0, -1), 'q' + key, key + "'", key.toUpperCase()]) {
    probes++;
    if (lexicon.has(probe) !== entries.has(probe)) {
      if (errors++ < 10) console.log(`probe ${JSON.stringify(probe)} answered wrongly`);
    }
  }
}
let count = 0;
for (const [key] of lexicon.entries()) if (entries.has(key)) count++;
if (count !== entries.size || lexicon.size !== entries.size) {
  errors++;
  console.log(`entry count: tsv ${entries.size}, bin ${lexicon.size}, matched ${count}`);
}
console.log(`${entries.size} entries looked up (${(1000 * lookupMs / entries.size).toFixed(2)} µs each), ${probes} probes, load ${loadMs.toFixed(1)} ms: ${errors} errors`);
process.exit(errors ? 1 : 0);
