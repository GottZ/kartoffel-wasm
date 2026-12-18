// Shared helpers for the headless-Chrome tests: launch, problem collection, the list of every host
// the page or its workers asked for, and the page's test hooks (window.kartoffel).
const puppeteer = require('/usr/lib/node_modules/puppeteer');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function launch({ profile = null } = {}) {
  const dir = profile ?? fs.mkdtempSync(path.join(os.homedir(), '.cache', 'kartoffel-test-'));
  const browser = await puppeteer.launch({
    headless: true,
    userDataDir: dir,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });
  const cleanup = async () => {
    await browser.close();
    if (!profile) fs.rmSync(dir, { recursive: true, force: true });
  };
  return { browser, cleanup, profile: dir };
}

/** Watch a page: console errors and warnings, page errors, failed requests, every requested host. */
async function watch(page, { stripIsolation = false } = {}) {
  const state = { problems: [], hosts: new Set(), urls: [], bytes: 0 };
  page.on('console', (m) => {
    if (['error', 'warning', 'assert'].includes(m.type())) state.problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => state.problems.push(`pageerror: ${e.message}`));
  const track = async (client, label) => {
    await client.send('Network.enable');
    client.on('Network.requestWillBeSent', (e) => {
      const u = e.request.url;
      state.urls.push(`${label} ${u.length > 120 ? u.slice(0, 120) + '…' : u}`);
      try {
        const parsed = new URL(u);
        state.hosts.add(parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.host : parsed.protocol);
      } catch {
        state.hosts.add('unparsable');
      }
    });
    client.on('Network.loadingFinished', (e) => { state.bytes += e.encodedDataLength; });
    client.on('Network.loadingFailed', (e) => {
      if (!e.canceled) state.problems.push(`requestfailed (${label}): ${e.errorText}`);
    });
  };
  const client = await page.createCDPSession();
  await track(client, 'page');
  page.on('workercreated', (w) => track(w.client, 'worker').catch(() => {}));
  if (stripIsolation) {
    // remove COOP/COEP from every response: the page is then not crossOriginIsolated
    await client.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Response' }] });
    client.on('Fetch.requestPaused', async (e) => {
      const headers = (e.responseHeaders || []).filter((h) => !/^cross-origin-(opener|embedder)-policy$/i.test(h.name));
      try {
        if (e.responseStatusCode && e.responseStatusCode >= 300 && e.responseStatusCode < 400) {
          await client.send('Fetch.continueRequest', { requestId: e.requestId });
          return;
        }
        const body = await client.send('Fetch.getResponseBody', { requestId: e.requestId });
        await client.send('Fetch.fulfillRequest', {
          requestId: e.requestId,
          responseCode: e.responseStatusCode || 200,
          responseHeaders: headers,
          body: body.base64Encoded ? body.body : Buffer.from(body.body).toString('base64'),
        });
      } catch (err) {
        state.problems.push(`intercept: ${err.message}`);
        await client.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => {});
      }
    });
  }
  return state;
}

async function openReady(browser, url, opts = {}) {
  const page = await browser.newPage();
  if (opts.viewport) await page.setViewport(opts.viewport);
  const state = await watch(page, opts);
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'load', timeout: 180000 });
  await page.waitForFunction(() => window.kartoffel, { timeout: 60000 });
  const ready = await page.evaluate(() => window.kartoffel.ready());
  const readyMs = Date.now() - t0;
  return { page, state, ready, readyMs };
}

/** Hosts other than the page's own (data: and blob: of the same page are local, not hosts). */
function foreignHosts(state, url) {
  const own = new URL(url).host;
  return [...state.hosts].filter((h) => h !== own && h !== 'data:' && h !== 'blob:');
}

function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function writeF32(file, arr) {
  fs.writeFileSync(file, Buffer.from(new Float32Array(arr).buffer));
}

function wavInfo(bytes) {
  const b = Buffer.from(bytes);
  const info = {
    riff: b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE',
    format: b.readUInt16LE(20),
    channels: b.readUInt16LE(22),
    sampleRate: b.readUInt32LE(24),
    bits: b.readUInt16LE(34),
    dataBytes: b.readUInt32LE(40),
  };
  const n = info.dataBytes / 2;
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const s = b.readInt16LE(44 + i * 2) / 32768;
    sum += s * s;
    peak = Math.max(peak, Math.abs(s));
  }
  info.seconds = n / info.sampleRate;
  info.rms = Math.sqrt(sum / Math.max(1, n));
  info.peak = peak;
  return info;
}

module.exports = { launch, watch, openReady, foreignHosts, readJsonl, writeF32, wavInfo };
