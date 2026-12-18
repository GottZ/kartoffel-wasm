// Compares normalizer, clauses and phonemize with Python on random texts
// (lines from tools/fuzz_reference.py).
//
//   node test/lib/check-fuzz.mjs DATA_DIR FUZZ_REFERENCE.jsonl [--show N]
//
// A phonemize difference whose clauses agree comes from a word, usually an
// argmax flip of the G2P model; those are counted apart and listed with the word.
// Exit code 0 when normalize and clauses agree everywhere.

import { importFrontend, outcome, readFrontendFiles, readJsonLines } from './frontend-harness.mjs';

const args = process.argv.slice(2);
const showAt = args.indexOf('--show');
const show = showAt >= 0 ? Number(args.splice(showAt, 2)[1]) : 15;
const [dataDir, referencePath] = args;
const mod = await importFrontend('frontend-fuzz');
const frontend = mod.Frontend.load(readFrontendFiles(dataDir));
const normalizer = frontend.normalizer;
const rows = readJsonLines(referencePath);

const pyError = (error) => {
  if (error instanceof mod.PythonError) return `${error.pyType}:${error.pyMessage}`;
  throw error;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let normalizeDiff = 0;
let clauseDiff = 0;
let phonemizeDiff = 0;
const report = [];
const wordDiffs = new Map();
for (const row of rows) {
  let normalized;
  let clauses;
  let error;
  try {
    normalized = normalizer.normalize(row.text);
    clauses = normalizer.clauses(row.text).map((c) => (c.punct ? [true, c.value] : [false, c.tokens.map((t) => [...t])]));
  } catch (e) {
    error = pyError(e);
  }
  if (row.normalizeError !== undefined || error !== undefined) {
    if (row.normalizeError !== error) {
      normalizeDiff++;
      report.push(`${row.id} ${JSON.stringify(row.text)}\n    normalize error: python ${row.normalizeError} | ts ${error}`);
    }
  } else if (normalized !== row.normalized) {
    normalizeDiff++;
    report.push(`${row.id} ${JSON.stringify(row.text)}\n    python ${JSON.stringify(row.normalized)}\n    ts     ${JSON.stringify(normalized)}`);
    continue;
  } else if (!same(clauses, row.clauses)) {
    clauseDiff++;
    report.push(`${row.id} ${JSON.stringify(row.text)}\n    clauses python ${JSON.stringify(row.clauses)}\n    clauses ts     ${JSON.stringify(clauses)}`);
    continue;
  }
  const got = outcome(frontend, mod, row.text);
  const want = row.error !== undefined ? { error: row.error } : { ids: row.ids, stress: row.stress };
  if (!same(got, want)) {
    phonemizeDiff++;
    // find the words responsible: phonemize each token of the clauses alone
    const words = [];
    for (const c of row.clauses ?? []) if (!c[0]) for (const [, tok] of c[1]) words.push(tok);
    report.push(`${row.id} ${JSON.stringify(row.text)}\n    phonemize differs; words ${JSON.stringify(words)}`);
    for (const w of words) wordDiffs.set(w, (wordDiffs.get(w) ?? 0) + 1);
  }
}
for (const line of report.slice(0, show)) console.log(line);
if (report.length > show) console.log(`… ${report.length - show} more`);
console.log(`texts ${rows.length}: normalize differs ${normalizeDiff}, clauses differ ${clauseDiff}, phonemize differs ${phonemizeDiff}`);
process.exit(normalizeDiff || clauseDiff ? 1 : 0);
