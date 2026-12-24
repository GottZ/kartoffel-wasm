// Every voice of the model speaks (each with one emotion, the model's emotions taking turns), and one
// voice speaks all of them. Each result must be finite audio of plausible length and energy.
//
//   node test/voices.cjs URL [OUT.json]
const fs = require('fs');
const { launch, openReady, foreignHosts } = require('./lib/browser.cjs');

const [url, outFile] = process.argv.slice(2);
const TEXT = 'Guten Morgen, wie geht es dir heute?';

function stats(pieces) {
  const all = pieces.flat();
  let sum = 0;
  let peak = 0;
  let finite = true;
  for (const v of all) {
    if (!Number.isFinite(v)) finite = false;
    sum += v * v;
    peak = Math.max(peak, Math.abs(v));
  }
  return { seconds: all.length / 24000, rms: Math.sqrt(sum / Math.max(1, all.length)), peak, finite };
}

(async () => {
  const { browser, cleanup } = await launch();
  const rows = [];
  let failed = 0;
  try {
    const { page, state } = await openReady(browser, url);
    const model = await page.evaluate(() => {
      const voices = [...document.querySelectorAll('#voice option')].map((o) => o.value);
      const emotions = [...document.querySelectorAll('input[name="emotion"]')].map((i) => i.value);
      return { voices, emotions };
    });
    const jobs = model.voices.map((voice, i) => ({ voice, emotion: model.emotions[i % model.emotions.length], scale: 1 }));
    for (const emotion of model.emotions) jobs.push({ voice: 'f01', emotion, scale: 1.25 });
    for (const job of jobs) {
      let row;
      try {
        const r = await page.evaluate((t, v) => window.kartoffel.synthesize(t, v), TEXT, job);
        const s = stats(r.pieces);
        const ok = s.finite && s.seconds > 1 && s.seconds < 8 && s.rms > 0.03 && s.peak > 0.85 && s.peak <= 0.93;
        row = { ...job, ok, ...s, computeMs: r.computeMs };
      } catch (e) {
        row = { ...job, ok: false, error: e.message };
      }
      if (!row.ok) failed++;
      rows.push(row);
      console.log(`${row.ok ? 'ok  ' : 'FAIL'} ${job.voice} ${job.emotion} ${row.seconds ? row.seconds.toFixed(2) + ' s rms ' + row.rms.toFixed(3) : row.error}`);
    }
    const foreign = foreignHosts(state, url);
    if (foreign.length || state.problems.length) {
      failed++;
      console.log(`FAIL hosts ${foreign.join(',')} problems ${state.problems.join(' | ')}`);
    }
    console.log(`${model.voices.length} voices, ${model.emotions.length} emotions, ${jobs.length} syntheses, ${failed} failed`);
  } finally {
    await cleanup();
  }
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(rows, null, 1));
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
