// Shared helpers for the front-end tests: bundle src/frontend with esbuild, load the
// data files, read JSON lines split at "\n" only (texts contain U+2028 and U+001C).

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Bundle src/frontend/index.ts to .work/build/<name>.mjs and import it. */
export async function importFrontend(name = 'frontend-test') {
  const outfile = join(ROOT, '.work', 'build', `${name}.mjs`);
  await build({
    entryPoints: [join(ROOT, 'src', 'frontend', 'index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    outfile,
    logLevel: 'warning',
  });
  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
}

export function readFrontendFiles(dataDir) {
  return {
    lexicon: new Uint8Array(readFileSync(join(dataDir, 'lexicon.bin'))),
    g2p: new Uint8Array(readFileSync(join(dataDir, 'g2p.bin'))),
    tables: JSON.parse(readFileSync(join(dataDir, 'tables.json'), 'utf8')),
  };
}

export function readJsonLines(path) {
  return readFileSync(path, 'utf8').split('\n').filter((line) => line).map((line) => JSON.parse(line));
}

/** The outcome of one phonemize call in the reference's notation. */
export function outcome(frontend, mod, text) {
  try {
    const ph = frontend.phonemize(text);
    return { ids: ph.ids, stress: ph.stress };
  } catch (error) {
    if (error instanceof mod.FrontendError) return { error: error.kind };
    if (error instanceof mod.PythonError) {
      return { error: error.pyType === 'ValueError' ? `value:${error.pyMessage}` : `${error.pyType}:${error.pyMessage}` };
    }
    throw error;
  }
}
