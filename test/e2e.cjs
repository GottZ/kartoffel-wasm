// End to end in the browser: the eight samples of the model card (text, voice, emotion) with seed
// 1234 go through the page's worker. Written to OUTDIR for test/e2e.py compare:
//   NN.json (tokens, durations, timings), NN.mel.f32 / NN.f0.f32 / NN.uv.f32 (acoustic model
//   output before the vocoder), NN.wav.f32 (the page's speak path: split, synthesize, vocode,
//   normalize).
//
//   node test/e2e.cjs URL OUTDIR
const fs = require('fs');
const { launch, openReady, writeF32, foreignHosts } = require('./lib/browser.cjs');

const [url, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });

const G = 'Ich kann es kaum glauben, dass wir das heute wirklich geschafft haben';
const EXAMPLES = [
  [`${G}.`, 'm10', 'neutral'],
  [`${G}!`, 'm10', 'happy'],
  [`${G}!`, 'm10', 'angry'],
  [`${G}.`, 'm10', 'sad'],
  ['Das ist ja der absolute Wahnsinn, schau dir dieses Ergebnis auf deiner CPU an!', 'f01', 'excited'],
  ['Warte mal, hast du dieses seltsame Geräusch draußen im Wald auch gehört?', 'f01', 'fearful'],
  ['Moment mal — das ganze Modell hat wirklich nur fünfundzwanzig Megabyte und acht Emotionen?', 'm22', 'surprised'],
  ['Guten Morgen, hier ist die Zusammenfassung der wichtigsten Nachrichten des Tages aus Wissenschaft, Software und künstlicher Intelligenz.', 's01', 'neutral'],
];

(async () => {
  const { browser, cleanup } = await launch();
  try {
    const { page, state, ready } = await openReady(browser, url);
    const meta = { url, chrome: await browser.version(), threads: ready.threads, examples: [] };
    for (let i = 0; i < EXAMPLES.length; i++) {
      const [text, voice, emotion] = EXAMPLES[i];
      const v = { voice, emotion, scale: 1, seed: 1234, steps: 1 };
      const ph = await page.evaluate((t) => window.kartoffel.phonemize(t), text);
      const ac = await page.evaluate((ids, st, vv) => window.kartoffel.acoustic(ids, st, vv), ph.ids, ph.stress, v);
      const sy = await page.evaluate((t, vv) => window.kartoffel.synthesize(t, vv), text, v);
      const nn = String(i).padStart(2, '0');
      writeF32(`${out}/${nn}.mel.f32`, ac.mel);
      writeF32(`${out}/${nn}.f0.f32`, ac.f0);
      writeF32(`${out}/${nn}.uv.f32`, ac.uv);
      writeF32(`${out}/${nn}.wav.f32`, sy.pieces.flat());
      const rec = { text, ...v, ids: ph.ids, stress: ph.stress, durations: ac.durations, frames: ac.f0.length, pieces: sy.pieces.length,
        acousticMs: ac.ms, computeMs: sy.computeMs, audioSeconds: sy.audioSeconds };
      fs.writeFileSync(`${out}/${nn}.json`, JSON.stringify(rec));
      meta.examples.push({ text, voice, emotion, frames: rec.frames, pieces: rec.pieces, audioSeconds: sy.audioSeconds, computeMs: sy.computeMs });
      console.log(`${nn} ${voice} ${emotion}: ${rec.frames} frames, ${sy.audioSeconds.toFixed(2)} s audio in ${(sy.computeMs / 1000).toFixed(2)} s`);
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
