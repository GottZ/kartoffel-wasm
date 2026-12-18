// Phone-sized screen (375 x 740, touch, device pixel ratio 2) in light and dark mode: nothing is
// wider than the screen, buttons are big enough to tap, an example can be tapped and is spoken.
//
//   node test/narrow.cjs URL OUTDIR
const fs = require('fs');
const { launch, openReady } = require('./lib/browser.cjs');

const [url, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });

(async () => {
  const { browser, cleanup } = await launch();
  let failed = 0;
  const check = (name, ok, detail = '') => {
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
  };
  try {
    const viewport = { width: 375, height: 740, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
    const { page, state } = await openReady(browser, url, { viewport });
    const layout = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      small: [...document.querySelectorAll('button, select, input, textarea, summary, .emotion-grid span')]
        .filter((e) => e.offsetParent !== null && e.type !== 'radio')
        .map((e) => ({ id: e.id || e.className || e.tagName, h: e.getBoundingClientRect().height }))
        .filter((e) => e.h < 40),
      order: [...document.querySelectorAll('#text, #voice, #speak, #track, #examples')]
        .map((e) => [e.id, Math.round(e.getBoundingClientRect().top + window.scrollY)]),
    }));
    check('no horizontal overflow', layout.scrollWidth <= layout.innerWidth, `${layout.scrollWidth} <= ${layout.innerWidth}`);
    check('tap targets >= 40 px', layout.small.length === 0, JSON.stringify(layout.small));
    const tops = Object.fromEntries(layout.order);
    check('text first, then settings, then track and examples', tops.text < tops.voice && tops.voice < tops.speak && tops.speak < tops.track && tops.track < tops.examples, JSON.stringify(tops));
    await page.screenshot({ path: `${out}/narrow-light.png`, fullPage: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await page.screenshot({ path: `${out}/narrow-dark.png`, fullPage: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
    const example = await page.$('.example');
    await example.tap();
    await page.waitForFunction(() => /^Fertig/.test(document.getElementById('status').textContent), { timeout: 120000 });
    const status = await page.$eval('#status', (e) => e.textContent);
    check('tap example speaks', /Fertig/.test(status), status);
    await page.screenshot({ path: `${out}/narrow-spoken.png` });
    check('no console problems', state.problems.length === 0, state.problems.join(' | '));
  } finally {
    await cleanup();
  }
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
