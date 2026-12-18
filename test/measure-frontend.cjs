// Measure a front-end prototype page (test/proto) in headless Chrome: time until the front end is
// ready (cold and warm cache), bytes over the wire, memory, phonemize latency, and optionally the
// token parity over a corpus.
//
//   node test/measure-frontend.cjs URL OUT.json [CORPUS.jsonl REF.jsonl]
const puppeteer = require('/usr/lib/node_modules/puppeteer');
const fs = require('fs');
const os = require('os');
const path = require('path');

const [url, outFile, corpusFile, refFile] = process.argv.slice(2);
const EXAMPLES = [
  'Ich kann es kaum glauben, dass wir das heute wirklich geschafft haben.',
  'Ich kann es kaum glauben, dass wir das heute wirklich geschafft haben!',
  'Das ist ja der absolute Wahnsinn, schau dir dieses Ergebnis auf deiner CPU an!',
  'Warte mal, hast du dieses seltsame Geräusch draußen im Wald auch gehört?',
  'Moment mal — das ganze Modell hat wirklich nur fünfundzwanzig Megabyte und acht Emotionen?',
  'Guten Morgen, hier ist die Zusammenfassung der wichtigsten Nachrichten des Tages aus Wissenschaft, Software und künstlicher Intelligenz.',
  'Am 3. Mai 2024 um 18:30 Uhr kostete das 12,50 € bei 21 °C.',
  'Die KI-gestützte Text-zu-Sprache-Synthese läuft z. B. auf der CPU.',
];

function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

async function attachBytes(page) {
  const counter = { bytes: 0, requests: 0, hosts: new Set() };
  const track = async (client) => {
    await client.send('Network.enable');
    client.on('Network.requestWillBeSent', (e) => counter.hosts.add(new URL(e.request.url).host || e.request.url.split(':')[0]));
    client.on('Network.loadingFinished', (e) => {
      counter.bytes += e.encodedDataLength;
      counter.requests += 1;
    });
  };
  await track(await page.createCDPSession());
  page.on('workercreated', (w) => track(w.client).catch(() => {}));
  return counter;
}

async function visit(browser, label) {
  const page = await browser.newPage();
  const problems = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const bytes = await attachBytes(page);
  const started = Date.now();
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.proto, { timeout: 120000 });
  const ready = await page.evaluate(() => window.proto.ready());
  const readyAt = await page.evaluate(() => performance.now());
  const wall = Date.now() - started;
  const lat = [];
  for (const t of EXAMPLES) lat.push((await page.evaluate((s) => window.proto.phonemize(s), t)).ms);
  for (let k = 0; k < 2; k++) for (const t of EXAMPLES) lat.push((await page.evaluate((s) => window.proto.phonemize(s), t)).ms);
  const firstCall = lat.slice(0, EXAMPLES.length);
  const warm = lat.slice(EXAMPLES.length).sort((a, b) => a - b);
  let memory = null;
  try {
    memory = await page.evaluate(async () => (await performance.measureUserAgentSpecificMemory()).bytes);
  } catch (e) {
    memory = 'unavailable: ' + e.message;
  }
  const result = {
    label,
    ready,
    readyAtMs: readyAt,
    wallMs: wall,
    bytesOverWire: bytes.bytes,
    requests: bytes.requests,
    hosts: [...bytes.hosts],
    firstCallMs: firstCall,
    warmMedianMs: warm[Math.floor(warm.length / 2)],
    warmMaxMs: warm[warm.length - 1],
    memoryBytes: memory,
    problems,
  };
  return { page, result };
}

(async () => {
  const profile = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'kartoffel-measure-'));
  const browser = await puppeteer.launch({
    headless: true,
    userDataDir: profile,
    args: ['--no-sandbox', '--enable-features=SharedArrayBuffer'],
  });
  const version = await browser.version();
  const cold = await visit(browser, 'cold');
  let parity = null;
  if (corpusFile && refFile) {
    const corpus = readJsonl(corpusFile);
    const ref = new Map(readJsonl(refFile).map((r) => [r.id, r]));
    const t = Date.now();
    const res = await cold.page.evaluate((texts) => window.proto.batch(texts), corpus.map((r) => r.text));
    const diffs = [];
    corpus.forEach((row, i) => {
      const got = res.results[i];
      const want = ref.get(row.id);
      const same = want.error ? got.error === want.error
        : !got.error && JSON.stringify(got.ids) === JSON.stringify(want.ids) && JSON.stringify(got.stress) === JSON.stringify(want.stress);
      if (!same) diffs.push({ id: row.id, text: row.text.slice(0, 80), want: want.error ?? want.ids.length, got: got.error ?? got.ids.length });
    });
    parity = { texts: corpus.length, differences: diffs.length, examples: diffs.slice(0, 30), batchMs: res.ms, wallMs: Date.now() - t };
  }
  await cold.page.close();
  const warm = await visit(browser, 'warm');
  await warm.page.close();
  await browser.close();
  fs.rmSync(profile, { recursive: true, force: true });
  const out = { url, chrome: version, cpu: os.cpus()[0].model, cores: os.cpus().length, cold: cold.result, warm: warm.result, parity };
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ ...out, parity: parity && { ...parity, examples: parity.examples.slice(0, 5) } }, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
