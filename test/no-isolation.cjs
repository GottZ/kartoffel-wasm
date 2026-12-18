// Without cross-origin isolation (COOP/COEP removed from every response by the test), the page
// must still work: one ONNX thread, no SharedArrayBuffer, a sentence is spoken.
//
//   node test/no-isolation.cjs URL
const { launch, openReady, foreignHosts } = require('./lib/browser.cjs');

const [url] = process.argv.slice(2);

(async () => {
  const { browser, cleanup } = await launch();
  let failed = 0;
  const check = (name, ok, detail = '') => {
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
  };
  try {
    const { page, state, ready, readyMs } = await openReady(browser, url, { stripIsolation: true });
    const coi = await page.evaluate(() => self.crossOriginIsolated);
    check('not crossOriginIsolated', coi === false, String(coi));
    check('one thread', ready.threads === 1 && ready.crossOriginIsolated === false, `threads ${ready.threads}, ready in ${readyMs} ms`);
    const r = await page.evaluate(() =>
      window.kartoffel.synthesize('Das ist ja der absolute Wahnsinn, schau dir dieses Ergebnis auf deiner CPU an!', { voice: 'f01', emotion: 'excited' }));
    const seconds = r.pieces.reduce((a, p) => a + p.length, 0) / 24000;
    check('speaks', seconds > 2 && seconds < 10, `${seconds.toFixed(2)} s audio in ${(r.computeMs / 1000).toFixed(2)} s, ${(seconds / (r.computeMs / 1000)).toFixed(1)}x realtime`);
    const r2 = await page.evaluate(() =>
      window.kartoffel.synthesize('Warte mal, hast du dieses seltsame Geräusch draußen im Wald auch gehört?', { voice: 'f01', emotion: 'fearful' }));
    check('speaks again', r2.audioSeconds > 2, `${r2.audioSeconds.toFixed(2)} s audio in ${(r2.computeMs / 1000).toFixed(2)} s, ${(r2.audioSeconds / (r2.computeMs / 1000)).toFixed(1)}x realtime, load average ${require('os').loadavg()[0].toFixed(1)}`);
    check('no foreign hosts', foreignHosts(state, url).length === 0, [...state.hosts].join(', '));
    check('no console problems', state.problems.length === 0, state.problems.join(' | '));
  } finally {
    await cleanup();
  }
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
