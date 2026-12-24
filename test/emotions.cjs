// An emotion changes what the model computes, and strength 0 does not: same text, voice and seed,
// the acoustic model's output per emotion against neutral. Also: the page starts on voice m10.
//
//   node test/emotions.cjs URL [OUT.json]
const fs = require('fs');
const { launch, openReady, foreignHosts } = require('./lib/browser.cjs');

const [url, outFile] = process.argv.slice(2);
const TEXT = 'Ich kann es kaum glauben, dass wir das heute wirklich geschafft haben!';

(async () => {
  const { browser, cleanup } = await launch();
  let failed = 0;
  const check = (name, ok, detail = '') => {
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
  };
  const rows = [];
  try {
    const { page, state } = await openReady(browser, url);
    const start = await page.evaluate(() => ({
      voice: document.getElementById('voice').value,
      emotions: [...document.querySelectorAll('input[name="emotion"]')].map((i) => i.value),
    }));
    check('the page starts on m10', start.voice === 'm10', start.voice);
    const ph = await page.evaluate((t) => window.kartoffel.phonemize(t), TEXT);
    const run = (emotion, scale) => page.evaluate(async (ids, stress, v) => {
      const a = await window.kartoffel.acoustic(ids, stress, v);
      const voiced = [];
      for (let i = 0; i < a.f0.length; i++) if ((a.uv[i] ?? 1) > 0.5 && a.f0[i] > 0) voiced.push(a.f0[i]);
      return { mel: Array.from(a.mel), f0: voiced.reduce((s, x) => s + x, 0) / Math.max(1, voiced.length), samples: a.wave.length };
    }, ph.ids, ph.stress, { voice: 'm10', emotion, scale, seed: 1234, steps: 1, noise: 0 }); // noise 0: Nano has no seed
    const distance = (a, b) => {
      const n = Math.min(a.length, b.length);
      let d = 0;
      for (let i = 0; i < n; i++) d += Math.abs(a[i] - b[i]);
      return n ? d / n : 0;
    };
    const neutral = await run('neutral', 1);
    const zero = await run('neutral', 0);
    // neutral at strength 1 adds its own difference to neutral, which the graph computes on two paths:
    // rounding apart, not bit for bit
    const drift = neutral.mel.length === zero.mel.length ? neutral.mel.reduce((m, v, i) => Math.max(m, Math.abs(v - zero.mel[i])), 0) : Infinity;
    check('neutral is the same at every strength', drift < 1e-3, `max |mel difference| ${drift.toExponential(1)}`);
    for (const emotion of start.emotions.filter((e) => e !== 'neutral')) {
      const off = await run(emotion, 0);
      const on = await run(emotion, 1);
      const same = off.mel.length === zero.mel.length && off.mel.every((v, i) => v === zero.mel[i]);
      const d = distance(on.mel, neutral.mel);
      const pitch = (on.f0 / neutral.f0 - 1) * 100;
      const length = (on.samples / neutral.samples - 1) * 100;
      rows.push({ emotion, lengthPercent: length, identicalAtZero: same, melDistance: d, pitchPercent: pitch, seconds: on.samples / 24000 });
      check(`${emotion}: strength 0 is neutral`, same);
      // v0.6 on m10: every emotion is more than 1.0 away in the log-mel mean and 14 to 25 % up in pitch;
      // Nano is more than 3.0 away, and sad shows in the length more than in the pitch
      check(`${emotion}: strength 1 changes the result`, d > 0.5 && (Math.abs(pitch) > 5 || Math.abs(length) > 5), `mel ${d.toFixed(2)}, pitch ${pitch.toFixed(1)} %, length ${length.toFixed(1)} %`);
    }
    const foreign = foreignHosts(state, url);
    check('no foreign hosts, no console problems', !foreign.length && !state.problems.length, [...foreign, ...state.problems].join(' | '));
  } finally {
    await cleanup();
  }
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(rows, null, 1));
  console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
