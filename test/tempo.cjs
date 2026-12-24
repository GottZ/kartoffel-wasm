// Real-time factor in headless Chrome with 1, 2 and 4 ONNX threads (?threads=N; more than one needs
// crossOriginIsolated), of the model the address opens (?model=v0.6, otherwise Nano). Both models speak
// the eight samples of v0.6's card, so their figures compare; an emotion Nano lacks is spoken as happy.
// One warm-up pass, then three passes; the median total counts. Real-time factor = seconds of audio /
// seconds of computing in the worker.
//
//   node test/tempo.cjs URL [OUT.json]
const fs = require('fs');
const os = require('os');
const { launch, openReady } = require('./lib/browser.cjs');

const [url, outFile] = process.argv.slice(2);
const G = 'Ich kann es kaum glauben, dass wir das heute wirklich geschafft haben';
const EXAMPLES = [
  [`${G}.`, 'm10', 'neutral'], [`${G}!`, 'm10', 'happy'], [`${G}!`, 'm10', 'angry'], [`${G}.`, 'm10', 'sad'],
  ['Das ist ja der absolute Wahnsinn, schau dir dieses Ergebnis auf deiner CPU an!', 'f01', 'excited'],
  ['Warte mal, hast du dieses seltsame Geräusch draußen im Wald auch gehört?', 'f01', 'fearful'],
  ['Moment mal — das ganze Modell hat wirklich nur fünfundzwanzig Megabyte und acht Emotionen?', 'm22', 'surprised'],
  ['Guten Morgen, hier ist die Zusammenfassung der wichtigsten Nachrichten des Tages aus Wissenschaft, Software und künstlicher Intelligenz.', 's01', 'neutral'],
];

(async () => {
  const { browser, cleanup } = await launch();
  const results = { url, chrome: await browser.version(), cpu: os.cpus()[0].model, logicalCores: os.cpus().length, runs: [] };
  try {
    for (const threads of [1, 2, 4]) {
      const sep = url.includes('?') ? '&' : '?';
      const { page, ready } = await openReady(browser, `${url}${sep}threads=${threads}`);
      const pass = () => page.evaluate(async (examples) => {
        let audio = 0;
        let compute = 0;
        let first = 0;
        let before = null;
        let after = null;
        const known = [...document.querySelectorAll('input[name="emotion"]')].map((i) => i.value);
        for (const [text, voice, emotion] of examples) {
          const r = await window.kartoffel.synthesize(text, { voice, emotion: known.includes(emotion) ? emotion : 'happy' });
          if (!before) before = Object.fromEntries(Object.keys(r.stages).map((k) => [k, 0]));
          audio += r.audioSeconds;
          compute += r.computeMs;
          first += r.firstAudioMs;
          after = r.stages;
        }
        return { audio, compute, firstMean: first / examples.length, stagesTotal: after };
      }, EXAMPLES);
      const warm = await pass();
      const p1 = await pass();
      const p2 = await pass();
      const p3 = await pass();
      const passes = [p1, p2, p3].sort((a, b) => a.compute - b.compute);
      const med = passes[1];
      // stage totals are cumulative in the worker: the three timed passes together
      const share = Object.fromEntries(Object.entries(p3.stagesTotal).map(([k, v]) => [k, Math.round((v - warm.stagesTotal[k]) / 3)]));
      const run = { model: ready.model, requested: threads, threads: ready.threads, audioSeconds: med.audio, computeSeconds: med.compute / 1000,
        rtf: med.audio / (med.compute / 1000), firstAudioMeanMs: med.firstMean, stageMsPerPass: share, loadAverage1m: os.loadavg()[0] };
      results.runs.push(run);
      console.log(`${ready.model}, threads ${ready.threads}: ${run.rtf.toFixed(1)}x realtime (${run.audioSeconds.toFixed(1)} s audio in ${run.computeSeconds.toFixed(2)} s), first audio after ${run.firstAudioMeanMs.toFixed(0)} ms on average, ms per pass ${JSON.stringify(share)}, load average ${run.loadAverage1m.toFixed(1)}`);
      await page.close();
    }
  } finally {
    await cleanup();
  }
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(results, null, 1));
  const one = results.runs.find((r) => r.threads === 1);
  process.exit(one && one.rtf >= 2 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
