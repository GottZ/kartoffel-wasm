// UI states in headless Chrome: Stopp during a long text really stops (no audio after it, status
// and buttons right), the WAV button downloads exactly what was spoken, an example clicked while
// speaking replaces the running text, Ctrl+Enter speaks, and an out-of-range seed in the closed
// "Weitere Einstellungen" does not block speaking.
//
//   node test/ui.cjs URL OUTDIR
const fs = require('fs');
const path = require('path');
const { launch, openReady, foreignHosts, wavInfo } = require('./lib/browser.cjs');

const [url, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const LONG = [
  'Es war einmal ein kleines Dorf am Rande eines großen Waldes, in dem die Menschen seit Generationen Kartoffeln anbauten.',
  'Jeden Herbst feierten sie die Ernte mit einem Fest, zu dem Gäste aus der ganzen Gegend kamen.',
  'Die Kinder sammelten die kleinsten Knollen in Körben und brachten sie stolz zu ihren Großeltern.',
  'Am Abend brannte ein Feuer auf dem Marktplatz, und alle erzählten Geschichten aus vergangenen Jahren.',
  'Niemand wusste genau, wann diese Tradition begonnen hatte, doch jeder kannte die alten Lieder.',
  'Als der Winter kam, lagen die Felder still unter einer dicken Schicht aus Schnee und Eis.',
].join(' ');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const { browser, cleanup } = await launch();
  let failed = 0;
  const check = (name, ok, detail = '') => {
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
  };
  try {
    const { page, state } = await openReady(browser, url, { viewport: { width: 1280, height: 900 } });
    const st = () => page.evaluate(() => window.kartoffel.state());
    const setText = (t) => page.$eval('#text', (el, v) => { el.value = v; }, t);
    const waitStatus = (re, timeout = 120000) =>
      page.waitForFunction((src) => new RegExp(src).test(document.getElementById('status').textContent), { timeout }, re.source);

    // 1. Stopp during a long text
    await setText(LONG);
    await page.click('#speak');
    await waitStatus(/^Spricht/);
    await page.click('#stop');
    const atStop = await st();
    await waitStatus(/^Angehalten/, 15000);
    // "Sprechen" is free at once, whatever the worker still computes of the piece it was in
    check('stop: Sprechen is free at once', atStop.stopDisabled && !atStop.speakDisabled, JSON.stringify(atStop));
    await page.waitForFunction(() => !window.kartoffel.state().computing, { timeout: 120000 });
    await sleep(3000);
    const after = await st();
    check('stop: status and buttons', after.status === 'Angehalten.' && after.stopDisabled && !after.speakDisabled && !after.computing, JSON.stringify(after));
    check('stop: no audio after Stopp', after.pieces === atStop.pieces && after.playing === 0, `pieces at stop ${atStop.pieces}, 3 s later ${after.pieces}, playing ${after.playing}`);

    // 2. the WAV button saves what was spoken before the stop
    const client = await page.createCDPSession();
    const dir = path.resolve(out, 'download');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
    await page.click('#save');
    let file = null;
    for (let i = 0; i < 50 && !file; i++) {
      await sleep(200);
      file = fs.readdirSync(dir).find((f) => f.endsWith('.wav'));
    }
    if (file) {
      const info = wavInfo(fs.readFileSync(path.join(dir, file)));
      check('save button: WAV of the spoken part', info.riff && info.sampleRate === 24000 && Math.abs(info.seconds - after.samples / 24000) < 0.01,
        `${file}, ${info.seconds.toFixed(2)} s, page holds ${(after.samples / 24000).toFixed(2)} s`);
    } else {
      check('save button: WAV of the spoken part', false, 'no download');
    }

    // 3. an example clicked while a long text is being spoken replaces it
    await setText(LONG);
    await page.click('#speak');
    await waitStatus(/^Spricht/);
    const example = (await page.$$('.example'))[4];
    const wanted = await example.$eval('.example-text', (el) => el.textContent);
    await example.click();
    await waitStatus(/^Fertig/);
    await sleep(3000);
    const ex = await st();
    const textNow = await page.$eval('#text', (el) => el.value);
    check('example while speaking replaces the text', ex.status === 'Fertig: 1 Abschnitt.' && ex.pieces === 1 && textNow === wanted && !ex.computing,
      JSON.stringify(ex));

    // 4. Ctrl+Enter in the text field speaks
    await setText('Mit Steuerung und Eingabe geht es auch ohne die Maus, ganz bequem von der Tastatur aus.');
    await page.focus('#text');
    await page.keyboard.down('Control');
    await page.keyboard.press('Enter');
    await page.keyboard.up('Control');
    await waitStatus(/^Fertig/);
    check('Ctrl+Enter speaks', (await st()).pieces === 1);

    // 5. seed out of range while "Weitere Einstellungen" is closed
    await page.$eval('#seed', (el) => { el.value = '-5'; });
    const open = await page.$eval('details.more', (el) => el.open);
    await page.click('#speak');
    await waitStatus(/^Fertig/);
    check('seed -5 with closed settings speaks', !open, (await st()).status);

    check('no foreign hosts', foreignHosts(state, url).length === 0, [...state.hosts].join(', '));
    check('no console problems', state.problems.length === 0, state.problems.join(' | '));
  } finally {
    await cleanup();
  }
  console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
