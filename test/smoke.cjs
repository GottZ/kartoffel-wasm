// Smoke test: the page loads under its Content Security Policy without console errors and without
// asking any host but its own, the UI path (type, choose, "Sprechen") produces a sentence, and the
// WAV it saves is plausible. A second visit must load the files from the browser's cache.
//
//   node test/smoke.cjs URL OUTDIR
const fs = require('fs');
const { launch, openReady, foreignHosts, wavInfo } = require('./lib/browser.cjs');

const [url, out] = process.argv.slice(2);
if (!url || !out) {
  console.error('usage: node test/smoke.cjs URL OUTDIR');
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
};

(async () => {
  const { browser, cleanup } = await launch();
  try {
    const { page, state, ready, readyMs } = await openReady(browser, url, { viewport: { width: 1280, height: 900 } });
    check('ready', ready && ready.type === 'ready', `${readyMs} ms, threads ${ready.threads}, crossOriginIsolated ${ready.crossOriginIsolated}`);
    check('crossOriginIsolated', await page.evaluate(() => self.crossOriginIsolated));
    await page.screenshot({ path: `${out}/1-ready.png`, fullPage: true });

    await page.click('#text');
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyA');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('Guten Morgen, heute ist der 18. Dezember 2026. Um 9:30 Uhr beginnt die Sitzung im großen Saal.');
    await page.select('#voice', 'm10');
    await page.click('input[name="emotion"][value="happy"]');
    await page.click('#speak');
    await page.waitForFunction(() => /^Fertig/.test(document.getElementById('status').textContent), { timeout: 120000 });
    const status = await page.$eval('#status', (e) => e.textContent);
    const figures = await page.$$eval('#figures dd', (els) => els.map((e) => e.textContent));
    check('speak via UI', /Fertig: 2 Abschnitte/.test(status), `${status} | erster Ton ${figures[0]}, Rechenzeit ${figures[1]}, Länge ${figures[2]}, ${figures[3]}`);
    await page.screenshot({ path: `${out}/2-spoken.png`, fullPage: true });

    const bytes = await page.evaluate(() => window.kartoffel.wav());
    fs.writeFileSync(`${out}/smoke.wav`, Buffer.from(bytes));
    const info = wavInfo(bytes);
    check('wav header', info.riff && info.format === 1 && info.channels === 1 && info.bits === 16, JSON.stringify({ format: info.format, channels: info.channels, bits: info.bits }));
    check('wav sample rate', info.sampleRate === 24000, String(info.sampleRate));
    check('wav length', info.seconds > 2 && info.seconds < 12, `${info.seconds.toFixed(2)} s`);
    check('wav energy', info.rms > 0.03 && info.peak > 0.5 && info.peak <= 1, `rms ${info.rms.toFixed(3)}, peak ${info.peak.toFixed(3)}`);

    // keyboard: the controls are reachable with Tab, each with a visible focus ring (test/ui.cjs: Ctrl+Enter)
    await page.focus('#text');
    const order = [];
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press('Tab');
      order.push(await page.evaluate(() => {
        const a = document.activeElement;
        const ring = getComputedStyle(a).outlineStyle !== 'none' || getComputedStyle(a.nextElementSibling || a).outlineStyle !== 'none';
        return `${a.tagName.toLowerCase()}${a.id ? '#' + a.id : ''}${a.name ? '[' + a.name + ']' : ''}${ring ? '' : '(no ring)'}`;
      }));
    }
    check('keyboard order', order.length === 14 && !order.some((o) => o.includes('(no ring)')), order.join(' > '));

    const hostsFirst = [...state.hosts];
    const foreign = foreignHosts(state, url);
    check('no foreign hosts', foreign.length === 0, `requested hosts: ${hostsFirst.join(', ')}`);
    check('no console problems', state.problems.length === 0, state.problems.join(' | '));
    await page.close();

    // second visit: everything from Cache Storage
    const second = await openReady(browser, url);
    const files = ready.model === 'nano' ? 6 : 8;
    check('second visit from cache', second.ready.fromCache.length === files, `${second.ready.fromCache.length} of ${files} asset files from cache, ready in ${second.readyMs} ms, ${second.state.bytes} bytes over the wire`);
    check('second visit no problems', second.state.problems.length === 0, second.state.problems.join(' | '));
    await second.page.close();
  } finally {
    await cleanup();
  }
  fs.writeFileSync(`${out}/smoke.json`, JSON.stringify(checks, null, 1));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
