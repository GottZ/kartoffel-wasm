// Sentence split (src/worker/chunks.ts) over real token sequences, without a browser: the pieces
// put back together give the original sequence, every piece is framed by <bos>/<eos>, no piece is
// longer than MAX_TOKENS, and only the last piece of a text (or a piece cut for length) has fewer
// than MIN_PHONES phones.
//
//   node test/chunks-node.mjs REFERENCE.jsonl
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const [refFile] = process.argv.slice(2);
const out = await build({
  entryPoints: [new URL('../src/worker/chunks.ts', import.meta.url).pathname],
  bundle: true, format: 'esm', write: false, logLevel: 'warning',
});
const mod = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'));
const { splitTokens, BOS, EOS, MAX_TOKENS, MIN_PHONES } = mod;

const rows = readFileSync(refFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.ids);
let failures = 0;
let pieces = 0;
let multi = 0;
const fail = (id, why) => {
  failures++;
  if (failures <= 20) console.log(`FAIL ${id}: ${why}`);
};
for (const r of rows) {
  const ps = splitTokens(r.ids, r.stress);
  pieces += ps.length;
  if (ps.length > 1) multi++;
  const ids = [BOS, ...ps.flatMap((p) => p.ids.slice(1, -1)), EOS];
  const stress = [0, ...ps.flatMap((p) => p.stress.slice(1, -1)), 0];
  if (JSON.stringify(ids) !== JSON.stringify(r.ids) || JSON.stringify(stress) !== JSON.stringify(r.stress)) fail(r.id, 'pieces do not add up to the text');
  ps.forEach((p, i) => {
    if (p.ids[0] !== BOS || p.ids[p.ids.length - 1] !== EOS) fail(r.id, `piece ${i} not framed`);
    if (p.ids.length - 2 > MAX_TOKENS) fail(r.id, `piece ${i} has ${p.ids.length - 2} tokens`);
    const phones = p.ids.filter((t) => t >= 17 || t === 4).length;
    const cutForLength = ps.length > 1 && i < ps.length - 1 && ps.some((q) => q.ids.length - 2 > MAX_TOKENS * 0.8);
    if (phones < MIN_PHONES && i < ps.length - 1 && !cutForLength) fail(r.id, `piece ${i} has only ${phones} phones`);
    if (phones === 0) fail(r.id, `piece ${i} has nothing to say`);
  });
}
console.log(`${rows.length} token sequences, ${pieces} pieces, ${multi} texts split, ${failures} failures`);
process.exit(failures ? 1 : 0);
