// Front-end parity in the browser: every text of a corpus goes through the page's worker
// (window.kartoffel.phonemize) and the token ids, stress values and error kinds are compared with
// the original Python front end (tools/reference_frontend.py). Exit code 0 only with 0 differences.
//
//   node test/parity-frontend.cjs URL CORPUS.jsonl REFERENCE.jsonl [OUT.json]
const fs = require('fs');
const { launch, openReady, readJsonl, foreignHosts } = require('./lib/browser.cjs');

const [url, corpusFile, refFile, outFile] = process.argv.slice(2);
const SYMBOLS = ['<pad>', '<bos>', '<eos>', '<sp>', '<unk>', ',', '.', '?', '!', ';', ':', '"', "'", '(', ')', '—', '…',
  'p', 'b', 't', 'd', 'k', 'ɡ', 'f', 'v', 's', 'z', 'ʃ', 'ʒ', 'ç', 'x', 'h', 'pf', 'ts', 'tʃ', 'dʒ', 'm', 'n', 'ŋ', 'l', 'ʁ', 'j', 'w',
  'a', 'ɛ', 'ɪ', 'ɔ', 'ʊ', 'ʏ', 'œ', 'aː', 'eː', 'ɛː', 'iː', 'oː', 'uː', 'yː', 'øː', 'e', 'i', 'o', 'u', 'y', 'ø', 'ə', 'ɐ',
  'aɪ', 'aʊ', 'ɔɪ', 'ɑ̃', 'ɛ̃', 'ɔ̃', 'œ̃'];

(async () => {
  const corpus = readJsonl(corpusFile);
  const ref = new Map(readJsonl(refFile).map((r) => [r.id, r]));
  const { browser, cleanup } = await launch();
  let report;
  try {
    const { page, state } = await openReady(browser, url);
    const t0 = Date.now();
    const results = await page.evaluate(async (texts) => {
      const out = [];
      for (const t of texts) out.push(await window.kartoffel.phonemize(t));
      return out;
    }, corpus.map((r) => r.text));
    const ms = Date.now() - t0;
    const diffs = [];
    corpus.forEach((row, i) => {
      const want = ref.get(row.id);
      const got = results[i];
      if (want.error || got.error) {
        if (want.error !== got.error) diffs.push({ id: row.id, text: row.text.slice(0, 100), want: want.error ?? 'tokens', got: got.error ?? 'tokens' });
        return;
      }
      const n = Math.max(want.ids.length, got.ids.length);
      for (let k = 0; k < n; k++) {
        if (want.ids[k] !== got.ids[k] || want.stress[k] !== got.stress[k]) {
          const sym = (ids, st) => ids.slice(Math.max(0, k - 3), k + 4).map((id, j) => (st[Math.max(0, k - 3) + j] ? 'ˈˌ'[st[Math.max(0, k - 3) + j] - 1] : '') + SYMBOLS[id]).join(' ');
          diffs.push({ id: row.id, text: row.text.slice(0, 100), position: k, want: sym(want.ids, want.stress), got: sym(got.ids, got.stress) });
          break;
        }
      }
    });
    report = {
      url,
      texts: corpus.length,
      tokens: results.reduce((a, r) => a + (r.ids ? r.ids.length : 0), 0),
      differences: diffs.length,
      diffs,
      ms,
      foreignHosts: foreignHosts(state, url),
      problems: state.problems,
    };
  } finally {
    await cleanup();
  }
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(report, null, 1));
  console.log(`${report.texts} texts, ${report.tokens} tokens, ${report.differences} differences, ${(report.ms / 1000).toFixed(1)} s in the browser`);
  for (const d of report.diffs.slice(0, 20)) console.log(JSON.stringify(d));
  const bad = report.differences || report.foreignHosts.length || report.problems.length;
  if (report.foreignHosts.length || report.problems.length) console.log('hosts/problems:', report.foreignHosts, report.problems);
  process.exit(bad ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
