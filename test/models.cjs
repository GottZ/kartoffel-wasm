// The choice of the model: the page starts on Nano with emotion neutral, switching loads only the
// other model's files and changes voices, emotions, examples and settings with it, the address keeps
// the choice, a switch in the middle of a long text stops it, status and buttons say "loading" until
// the other model is there, and when it cannot be loaded the page goes back to the one it has.
//
//   node test/models.cjs URL
const { launch, openReady, watch, foreignHosts } = require('./lib/browser.cjs');

const [url] = process.argv.slice(2);
const LONG = 'Es war einmal ein kleines Dorf am Rande eines großen Waldes, in dem alle Kartoffeln anbauten. '.repeat(8);
const TEXT = 'Guten Morgen, wie geht es dir heute?';

(async () => {
  const { browser, cleanup } = await launch();
  let failed = 0;
  const check = (name, ok, detail = '') => {
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
  };
  try {
    const { page, state, ready } = await openReady(browser, url);
    const ui = () => page.evaluate(() => ({
      model: document.getElementById('model').value,
      voice: document.getElementById('voice').value,
      voices: document.querySelectorAll('#voice option').length,
      f04: !!document.querySelector('#voice option[value="f04"]'),
      emotions: [...document.querySelectorAll('input[name="emotion"]')].map((i) => i.value).join(' '),
      names: [...document.querySelectorAll('.emotion-grid span')].map((i) => i.textContent).join(' '),
      emotion: document.querySelector('input[name="emotion"]:checked')?.value,
      scaleOff: document.getElementById('scale').disabled,
      more: !document.getElementById('more').hidden,
      examples: document.querySelectorAll('.example').length,
      search: location.search,
      state: window.kartoffel.state(),
    }));
    const choose = async (id) => {
      await page.select('#model', id);
      return page.evaluate(() => window.kartoffel.ready());
    };
    const files = (from) => state.urls.slice(from).filter((u) => /\.gz$/.test(u)).map((u) => u.replace(/^.*\//, '').split('.')[0]).sort().join(' ');
    const speaks = async (v) => {
      const r = await page.evaluate((t, vv) => window.kartoffel.synthesize(t, vv), TEXT, v);
      return r.audioSeconds > 1 && r.audioSeconds < 8 && Object.keys(r.stages).sort().join(' ');
    };

    const start = await ui();
    check('starts on Nano, m10, neutral', ready.model === 'nano' && start.model === 'nano' && start.voice === 'm10' && start.emotion === 'neutral', JSON.stringify(start));
    check('Nano: 74 voices, four emotions', start.voices === 74 && start.f04 && start.emotions === 'neutral angry happy sad', start.names);
    check('Nano: strength is off for neutral, no seed and no flow steps', start.scaleOff && !start.more);
    check('first visit loads only Nano', files(0) === 'g2p lexicon nano-acoustic nano-vocoder ort-wasm-simd-threaded tables', files(0));
    await page.click('input[name="emotion"][value="angry"]');
    check('strength is on for an emotion', !(await ui()).scaleOff);
    check('Nano speaks', (await speaks({ voice: 'f04', emotion: 'angry' })) === 'acoustic vocoder');

    // the other model: only its own files, its own lists; the emotion stays
    await page.select('#voice', 'f04');
    let before = state.urls.length;
    const second = await choose('v0.6');
    const v06 = await ui();
    check('switch loads only the files of v0.6', second.model === 'v0.6' && files(before) === 'decoder encoder flow vocoder', files(before));
    check('v0.6: 73 voices, eight emotions, seed and steps', v06.voices === 73 && !v06.f04 && v06.voice === 'm10' && v06.emotions.split(' ').length === 8 && v06.more, v06.names);
    check('the emotion stays', v06.emotion === 'angry' && !v06.scaleOff, v06.emotion);
    check('the address names the model', /model=v0\.6/.test(v06.search), v06.search);
    check('v0.6 speaks', (await speaks({ voice: 'm10', emotion: 'excited' })) === 'decoder encoder flow vocoder');

    // back: nothing to download, an emotion Nano lacks becomes neutral
    await page.click('input[name="emotion"][value="fearful"]');
    before = state.urls.length;
    await choose('nano');
    const back = await ui();
    check('back to Nano downloads nothing', files(before) === '', files(before));
    check('an emotion Nano lacks becomes neutral', back.emotion === 'neutral' && back.scaleOff && !/model=/.test(back.search), JSON.stringify(back));
    check('Nano speaks again', (await speaks({ voice: 'm10', emotion: 'sad' })) === 'acoustic vocoder');

    // switching in the middle of a long text stops it; two quick switches end on the last one
    await page.$eval('#text', (el, v) => { el.value = v; }, LONG);
    await page.click('#speak');
    await page.waitForFunction(() => /^Spricht/.test(document.getElementById('status').textContent), { timeout: 60000 });
    await page.select('#model', 'v0.6');
    const during = await ui();
    check('switching while speaking stops', during.state.playing === 0 && during.state.speakDisabled && during.state.stopDisabled, JSON.stringify(during.state));
    await page.select('#model', 'nano');
    const third = await page.evaluate(() => window.kartoffel.ready());
    await page.waitForFunction(() => !document.getElementById('speak').disabled, { timeout: 60000 });
    const settled = await ui();
    check('two quick switches end on the last choice', third.model === 'nano' && settled.model === 'nano' && settled.state.ready && /^Bereit/.test(settled.state.status), JSON.stringify(settled.state));
    await page.$eval('#text', (el, v) => { el.value = v; }, TEXT);
    await page.click('#speak');
    await page.waitForFunction(() => /^Fertig/.test(document.getElementById('status').textContent), { timeout: 60000 });
    check('speaks after that', (await ui()).state.pieces === 1);
    check('no foreign hosts, no console problems', !foreignHosts(state, url).length && !state.problems.length, state.problems.join(' | '));

    // the address opens the other model
    const sep = url.includes('?') ? '&' : '?';
    const direct = await openReady(browser, `${url}${sep}model=v0.6`);
    check('?model=v0.6 opens v0.6', direct.ready.model === 'v0.6' && direct.ready.fromCache.length === 8, `${direct.ready.fromCache.length} files from cache`);
    await direct.page.close();
    await page.close();
  } finally {
    await cleanup();
  }

  // a download that hangs, then a model that cannot be loaded: a fresh browser with nothing in its cache
  const other = await launch();
  try {
    const page = await other.browser.newPage();
    await watch(page);
    let net = null;
    page.on('workercreated', async (w) => {
      try {
        if (net) return; // the runtime's threads are workers too; the first one is the page's
        net = w.client;
        await net.send('Network.enable');
      } catch { /* the checks below fail then */ }
    });
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction(() => window.kartoffel);
    await page.evaluate(() => window.kartoffel.ready());
    const now = () => page.evaluate(() => ({ ...window.kartoffel.state(), search: location.search, label: document.getElementById('model').value }));

    // the server does not answer the requests for v0.6: they stay paused
    const requests = await page.createCDPSession();
    let held = 0;
    requests.on('Fetch.requestPaused', () => { held++; });
    await requests.send('Fetch.enable', { patterns: [{ urlPattern: '*coder.*.onnx.gz' }, { urlPattern: '*flow.*' }] });
    await page.$eval('#text', (el, v) => { el.value = v; }, LONG);
    await page.click('#speak');
    await page.waitForFunction(() => /^Spricht/.test(document.getElementById('status').textContent), { timeout: 60000 });
    await page.select('#model', 'v0.6');
    await new Promise((r) => setTimeout(r, 4000)); // the old run has ended in the worker by now
    const slow = await now();
    check('the status stays on loading after the old run ends', held > 0 && /geladen/.test(slow.status) && slow.speakDisabled && !slow.ready, JSON.stringify(slow));
    const t0 = Date.now();
    await page.select('#model', 'nano');
    await page.evaluate(() => window.kartoffel.ready());
    const quick = await now();
    check('switching back does not wait for the download', Date.now() - t0 < 5000 && quick.model === 'nano' && !quick.speakDisabled, `${Date.now() - t0} ms`);

    await requests.send('Fetch.disable');
    await net.send('Network.setBlockedURLs', { urls: ['*encoder.*'] });
    for (const id of ['v0.6', 'nano', 'v0.6']) await page.select('#model', id);
    await page.waitForFunction(() => /ließ sich nicht laden/.test(document.getElementById('status').textContent), { timeout: 60000 });
    const after = await page.evaluate(() => ({ model: document.getElementById('model').value, emotions: document.querySelectorAll('input[name="emotion"]').length, ...window.kartoffel.state() }));
    check('a failed switch goes back to Nano', after.model === 'nano' && after.emotions === 4 && after.ready && !after.speakDisabled && !/model=/.test((await now()).search), JSON.stringify(after));
    await new Promise((r) => setTimeout(r, 1500));
    const r = await page.evaluate((t) => window.kartoffel.synthesize(t, { voice: 'm10' }), TEXT);
    check('and Nano still speaks', r.audioSeconds > 1 && Object.keys(r.stages).sort().join(' ') === 'acoustic vocoder', Object.keys(r.stages).join(' '));
  } finally {
    await other.cleanup();
  }
  console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
