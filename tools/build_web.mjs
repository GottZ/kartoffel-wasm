// Assemble dist/: content-hashed runtime, models and front-end data, bundled app and worker.
//
//   node tools/build_web.mjs --onnx DIR --upstream DIR --nano DIR --frontend DIR --out DIR
//       [--frontend-module FILE --extra DIR]
//
// --upstream is the repository of v0.6, --nano that of Nano; --onnx holds the exported acoustic
// graphs of v0.6 and Nano's vocoder (tools/export_onnx.py, tools/nano_vocoder.py).
//
// --frontend-module replaces src/frontend/index.ts in the worker bundle and --extra copies more
// files into dist/; test/proto uses both to build the Pyodide variant it measures.
//
// Every file the worker loads gets its sha256 (first 16 hex digits) in its name, so a new build
// never meets an old copy in the browser's cache. index.html and favicon.svg keep their names.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const root = resolve(new URL('..', import.meta.url).pathname);
const out = resolve(args.out ?? join(root, 'dist'));
const onnxDir = resolve(args.onnx);
const upstream = resolve(args.upstream);
const nano = resolve(args.nano);
const frontendDir = resolve(args.frontend);
const ortDir = join(root, 'node_modules', 'onnxruntime-web', 'dist');
const frontendModule = args['frontend-module'] ? resolve(args['frontend-module']) : null;

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

function hashed(src, name = basename(src)) {
  const buf = readFileSync(src);
  const ext = extname(name);
  const file = `${name.slice(0, -ext.length)}.${sha(buf).slice(0, 16)}${ext}`;
  copyFileSync(src, join(out, file));
  return { file, size: statSync(src).size };
}

// Worker assets are stored gzip-compressed (the worker inflates them with DecompressionStream),
// so the download is small whether or not the server compresses responses.
function hashedGz(src, name = basename(src)) {
  const raw = readFileSync(src);
  const gz = gzipSync(raw, { level: 9 });
  const ext = extname(name);
  const file = `${name.slice(0, -ext.length)}.${sha(gz).slice(0, 16)}${ext}.gz`;
  writeFileSync(join(out, file), gz);
  return { file, size: gz.length, rawSize: raw.length };
}

function writeHashed(name, content) {
  const ext = extname(name);
  const file = `${name.slice(0, -ext.length)}.${sha(content).slice(0, 16)}${ext}`;
  writeFileSync(join(out, file), content);
  return file;
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const v06Config = JSON.parse(readFileSync(join(upstream, 'config.json'), 'utf8'));
const nanoConfig = JSON.parse(readFileSync(join(nano, 'config.json'), 'utf8'));
const models = {
  nano: {
    voices: nanoConfig.speakers,
    usableVoices: nanoConfig.speakers,
    emotions: nanoEmotions(readFileSync(join(nano, 'kartoffel_tinyvoca.py'), 'utf8')),
    sampleRate: nanoConfig.sample_rate,
  },
  'v0.6': {
    voices: v06Config.speakers,
    usableVoices: v06Config.speakers.filter((v) => v !== 'f04'),
    emotions: v06Config.emotions,
    noiseScale: v06Config.arch.default_noise_scale,
    sampleRate: v06Config.sample_rate,
  },
};

/** Nano's config.json does not name the emotions; their order (the graph's input) is in the wrapper. */
function nanoEmotions(source) {
  const tuple = /^EMOTIONS = \(([^)]*)\)$/m.exec(source);
  const names = tuple ? [...tuple[1].matchAll(/"([a-z]+)"/g)].map((m) => m[1]) : [];
  if (names[0] !== 'neutral') throw new Error('EMOTIONS not found in kartoffel_tinyvoca.py');
  return names;
}

const ortMjs = hashed(join(ortDir, 'ort-wasm-simd-threaded.mjs'));
const assets = {
  shared: {
    ortWasm: hashedGz(join(ortDir, 'ort-wasm-simd-threaded.wasm')),
    ortMjs: { ...ortMjs, rawSize: ortMjs.size },
    lexicon: hashedGz(join(frontendDir, 'lexicon.bin')),
    g2p: hashedGz(join(frontendDir, 'g2p.bin')),
    tables: hashedGz(join(frontendDir, 'tables.json')),
  },
  models: {
    nano: {
      acoustic: hashedGz(join(nano, 'onnx', 'acoustic.onnx'), 'nano-acoustic.onnx'),
      vocoder: hashedGz(join(onnxDir, 'nano-vocoder.onnx')),
    },
    'v0.6': {
      encoder: hashedGz(join(onnxDir, 'encoder.onnx')),
      decoder: hashedGz(join(onnxDir, 'decoder.onnx')),
      flow: hashedGz(join(onnxDir, 'flow.onnx')),
      vocoder: hashedGz(join(upstream, 'onnx', 'vocoder.onnx')),
    },
  },
};

const common = {
  bundle: true,
  format: 'esm',
  target: ['chrome113', 'firefox115', 'safari16.4'],
  minify: true,
  legalComments: 'eof',
  write: false,
  logLevel: 'warning',
  conditions: ['onnxruntime-web-use-extern-wasm'],
};

const workerBuild = await build({
  ...common,
  entryPoints: [join(root, 'src', 'worker', 'worker.ts')],
  plugins: frontendModule
    ? [{ name: 'frontend-module', setup: (b) => b.onResolve({ filter: /frontend\/index$/ }, () => ({ path: frontendModule })) }]
    : [],
  define: { __ASSETS__: JSON.stringify(assets), __MODELS__: JSON.stringify(models) },
});
const workerFile = writeHashed('worker.js', workerBuild.outputFiles[0].contents);

const modelBytes = Object.fromEntries(Object.entries(assets.models).map(([id, files]) => [id, Object.values(files).reduce((n, a) => n + a.size, 0)]));
const appBuild = await build({
  ...common,
  entryPoints: [join(root, 'src', 'app', 'main.ts')],
  define: { __WORKER__: JSON.stringify('./' + workerFile), __MODELS__: JSON.stringify(models), __MODEL_BYTES__: JSON.stringify(modelBytes) },
});
const appFile = writeHashed('app.js', appBuild.outputFiles[0].contents);
const styleFile = writeHashed('style.css', readFileSync(join(root, 'web', 'style.css')));
const mascot = hashed(join(upstream, 'kartoffel.webp'));

const html = readFileSync(join(root, 'web', 'index.html'), 'utf8')
  .replace('__STYLE__', styleFile)
  .replace('__APP__', appFile)
  .replace('__MASCOT__', mascot.file);
if (/__[A-Z]+__/.test(html)) throw new Error('unreplaced placeholder in index.html');
writeFileSync(join(out, 'index.html'), html);
copyFileSync(join(root, 'web', 'favicon.svg'), join(out, 'favicon.svg'));
// license texts of what the page serves, linked from the page
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE.txt'));
copyFileSync(join(root, 'src', 'frontend', 'LICENSE'), join(out, 'frontend-LICENSE.txt'));
copyFileSync(join(root, 'src', 'frontend', 'NOTICE'), join(out, 'frontend-NOTICE.txt'));
const ortVersion = JSON.parse(readFileSync(join(root, 'node_modules', 'onnxruntime-web', 'package.json'), 'utf8')).version;
const ortLicenses = join(root, 'upstream', `onnxruntime-${ortVersion}`);
copyFileSync(join(ortLicenses, 'LICENSE'), join(out, 'onnxruntime-LICENSE.txt'));
copyFileSync(join(ortLicenses, 'ThirdPartyNotices.txt'), join(out, 'onnxruntime-ThirdPartyNotices.txt'));
if (args.extra) for (const f of readdirSync(resolve(args.extra))) copyFileSync(join(resolve(args.extra), f), join(out, f));

const manifest = { assets, worker: workerFile, app: appFile, style: styleFile, mascot: mascot.file };
writeFileSync(join(out, 'build.json'), JSON.stringify(manifest, null, 1) + '\n');
const sum = (group) => Object.values(group).reduce((n, a) => n + a.size, 0);
for (const [id, files] of Object.entries(assets.models)) {
  console.log(`dist: ${id}: ${((sum(assets.shared) + sum(files)) / 1e6).toFixed(1)} MB downloaded by the worker on a first visit, ${(sum(files) / 1e6).toFixed(1)} MB of it the model`);
}
