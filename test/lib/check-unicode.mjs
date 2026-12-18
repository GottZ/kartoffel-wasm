// Compares the front end's Python character semantics with Python itself for every
// code point (expectations from tools/unicode_expect.py).
//
//   node test/lib/check-unicode.mjs DATA_DIR EXPECT_DIR
//
// Checks PyUnicode.isSpace / isAlpha / digitValue, the translated \s \d \w \b
// patterns, PyUnicode.nfc (single code points and random combining sequences) and
// String.prototype.toLowerCase / toUpperCase on the characters the case-insensitive
// patterns can match. Exit code 0 when everything agrees.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { ROOT } from './frontend-harness.mjs';

const [dataDir, expectDir] = process.argv.slice(2);
const outfile = join(ROOT, '.work', 'build', 'unicode-check.mjs');
await build({
  stdin: {
    contents: "export { PyUnicode } from './unicode.ts'; export { compilePy } from './pyre.ts';",
    resolveDir: join(ROOT, 'src', 'frontend'),
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', outfile, logLevel: 'warning',
});
const { PyUnicode, compilePy } = await import(pathToFileURL(outfile).href);
const tables = JSON.parse(readFileSync(join(dataDir, 'tables.json'), 'utf8'));
const uni = new PyUnicode(tables.unicode);
const flags = new Uint8Array(readFileSync(join(expectDir, 'flags.bin')));
const strings = JSON.parse(readFileSync(join(expectDir, 'strings.json'), 'utf8'));

const full = (pattern) => new RegExp(`^(?:${compilePy(pattern, uni).source})$`, 'u');
const space = full(String.raw`\s`);
const digit = full(String.raw`\d`);
const word = full(String.raw`\w`);
const boundary = new RegExp(`^a(?:${compilePy(String.raw`\b`, uni).source})[\\s\\S]$`, 'u');

let errors = 0;
const fail = (message) => {
  if (errors++ < 20) console.log(message);
};
const hex = (cp) => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');

for (let cp = 0; cp < 0x110000; cp++) {
  const f = flags[2 * cp];
  const value = flags[2 * cp + 1];
  const ch = String.fromCodePoint(cp);
  const isSpace = (f & 1) !== 0;
  const isAlpha = (f & 2) !== 0;
  const isWord = (f & 4) !== 0;
  const isDecimal = (f & 8) !== 0;
  if (uni.isSpace(cp) !== isSpace) fail(`isSpace ${hex(cp)}`);
  if (uni.isAlpha(cp) !== isAlpha) fail(`isAlpha ${hex(cp)}`);
  if (uni.word.has(cp) !== isWord) fail(`word ${hex(cp)}`);
  if (uni.digitValue(cp) !== (isDecimal ? value : -1)) fail(`digitValue ${hex(cp)}`);
  if (uni.unassigned.has(cp) !== ((f & 16) !== 0)) fail(`unassigned ${hex(cp)}`);
  if (space.test(ch) !== isSpace) fail(`\\s ${hex(cp)}`);
  if (digit.test(ch) !== isDecimal) fail(`\\d ${hex(cp)}`);
  if (word.test(ch) !== isWord) fail(`\\w ${hex(cp)}`);
  if (boundary.test('a' + ch) !== !isWord) fail(`\\b ${hex(cp)}`);
}
const nfcChanged = new Map(strings.nfcSingle.map(([cp, s]) => [cp, s]));
for (let cp = 0; cp < 0x110000; cp++) {
  if (cp >= 0xd800 && cp <= 0xdfff) continue;
  const ch = String.fromCodePoint(cp);
  const want = nfcChanged.get(cp) ?? ch;
  if (uni.nfc(ch) !== want) fail(`nfc ${hex(cp)}`);
}
let naive = 0;
for (const [input, want] of strings.nfcSequences) {
  if (uni.nfc(input) !== want) fail(`nfc sequence ${JSON.stringify(input)}`);
  if (input.normalize('NFC') !== want) naive++;
}
for (const [cp, lower, upper] of strings.cases) {
  const ch = String.fromCodePoint(cp);
  if (ch.toLowerCase() !== lower) fail(`lower ${hex(cp)}`);
  if (ch.toUpperCase() !== upper) fail(`upper ${hex(cp)}`);
}
console.log(`code points 0x110000, NFC singles ${strings.nfcSingle.length}, NFC sequences ${strings.nfcSequences.length} ` +
  `(plain String.normalize would differ on ${naive}), case mappings ${strings.cases.length}: ${errors} differences`);
process.exit(errors ? 1 : 0);
