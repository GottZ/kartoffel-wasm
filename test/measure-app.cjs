// Load and latency figures of a build of the page in headless Chrome, used to compare the two
// front-end variants (TypeScript port, Python in Pyodide) and reported in the README:
//   - time from navigation until the worker is ready (models, runtime and front end loaded),
//     with an empty cache and again with the cache of the first visit,
//   - time from "speak" until the first audio for a model-card sample, right after ready and
//     once more after that,
//   - bytes over the wire (page and workers), memory of the page with its workers
//     (performance.measureUserAgentSpecificMemory).
//
//   node test/measure-app.cjs URL OUT.json
const fs = require('fs');
const os = require('os');
const { launch, openReady } = require('./lib/browser.cjs');

const [url, outFile] = process.argv.slice(2);
const FIRST = ['Das ist ja der absolute Wahnsinn, schau dir dieses Ergebnis auf deiner CPU an!', { voice: 'f01', emotion: 'excited' }];
const SECOND = ['Warte mal, hast du dieses seltsame Geräusch draußen im Wald auch gehört?', { voice: 'f01', emotion: 'fearful' }];

async function visit(browser, label) {
  const { page, state, ready } = await openReady(browser, url);
  const readyMs = await page.evaluate(() => performance.now());
  const first = await page.evaluate((t, v) => window.kartoffel.synthesize(t, v), ...FIRST);
  const second = await page.evaluate((t, v) => window.kartoffel.synthesize(t, v), ...SECOND);
  let memory;
  try {
    memory = await page.evaluate(async () => (await performance.measureUserAgentSpecificMemory()).bytes);
  } catch (e) {
    memory = `unavailable: ${e.message}`;
  }
  const r = {
    label,
    readyMs,
    workerTimings: ready.timings,
    threads: ready.threads,
    fromCache: ready.fromCache.length,
    firstSpeakToAudioMs: first.firstAudioMs,
    secondSpeakToAudioMs: second.firstAudioMs,
    openToFirstAudioMs: readyMs + first.firstAudioMs,
    bytesOverWire: state.bytes,
    memoryBytes: memory,
    problems: state.problems,
  };
  await page.close();
  return r;
}

(async () => {
  const { browser, cleanup } = await launch();
  const out = { url, chrome: await browser.version(), cpu: os.cpus()[0].model, logicalCores: os.cpus().length };
  try {
    out.cold = await visit(browser, 'cold');
    out.warm = await visit(browser, 'warm');
  } finally {
    await cleanup();
  }
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
