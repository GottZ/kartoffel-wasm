// Nano in the browser, for test/nano.py compare: every case of REFDIR/cases.json goes through the
// page's worker. Written to OUTDIR:
//   NN.json (tokens, durations, timings), NN.mel.f32 / NN.f0.f32 / NN.uv.f32 (acoustic model with
//   noise_scale 0, so that it can be compared number by number), NN.wav.f32 (the page's speak path
//   with the noise the model draws: split, synthesize, vocode, fade out, normalize).
//
//   node test/nano.cjs URL REFDIR OUTDIR
const fs = require('fs');
const { launch, openReady, writeF32, foreignHosts } = require('./lib/browser.cjs');

const [url, ref, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const cases = JSON.parse(fs.readFileSync(`${ref}/cases.json`, 'utf8'));

(async () => {
  const { browser, cleanup } = await launch();
  try {
    const { page, state, ready } = await openReady(browser, url);
    if (ready.model !== 'nano') throw new Error(`the page opened ${ready.model}, not nano`);
    const meta = { url, chrome: await browser.version(), threads: ready.threads, cases: cases.length, audioSeconds: 0, computeMs: 0 };
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const v = { voice: c.voice, emotion: c.emotion, scale: c.strength };
      const ph = await page.evaluate((t) => window.kartoffel.phonemize(t), c.text);
      const ac = await page.evaluate((ids, st, vv) => window.kartoffel.acoustic(ids, st, { ...vv, noise: 0 }), ph.ids, ph.stress, v);
      const sy = await page.evaluate((t, vv) => window.kartoffel.synthesize(t, vv), c.text, v);
      const nn = String(i).padStart(2, '0');
      writeF32(`${out}/${nn}.mel.f32`, ac.mel);
      writeF32(`${out}/${nn}.f0.f32`, ac.f0);
      writeF32(`${out}/${nn}.uv.f32`, ac.uv);
      writeF32(`${out}/${nn}.wav.f32`, sy.pieces.flat());
      fs.writeFileSync(`${out}/${nn}.json`, JSON.stringify({ ...v, text: c.text, ids: ph.ids, stress: ph.stress, durations: ac.durations,
        frames: ac.f0.length, pieces: sy.pieces.length, audioSeconds: sy.audioSeconds, computeMs: sy.computeMs }));
      meta.audioSeconds += sy.audioSeconds;
      meta.computeMs += sy.computeMs;
      console.log(`${nn} ${c.voice} ${c.emotion} ${c.strength}: ${ac.f0.length} frames, ${sy.audioSeconds.toFixed(2)} s audio in ${(sy.computeMs / 1000).toFixed(2)} s`);
    }
    meta.foreignHosts = foreignHosts(state, url);
    meta.problems = state.problems;
    fs.writeFileSync(`${out}/meta.json`, JSON.stringify(meta, null, 1));
    if (meta.foreignHosts.length || meta.problems.length) {
      console.log('FAIL hosts/problems', meta.foreignHosts, meta.problems);
      process.exitCode = 1;
    }
  } finally {
    await cleanup();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
