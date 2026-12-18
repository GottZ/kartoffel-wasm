# kartoffel-wasm

German text-to-speech in the browser: [Kartoffel-TinyVoca-v0.6](https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-v0.6)
by Sebastian Bodza (13 M parameters, 73 voices, 8 emotions with adjustable strength) runs
entirely in the page, on onnxruntime-web's WebAssembly backend. Live at <https://kartoffel.gottz.de/>.

Text and audio never leave the device: the page loads only its own files (no CDN, no fonts from
elsewhere, nothing from Hugging Face at run time) and computes in a Web Worker.

| Part | In the browser |
|------|----------------|
| Text front end (`dizione` + `tiny_voca.text`: normalization of numbers, dates, units, abbreviations; 700 000-word pronunciation lexicon; compound and suffix rules; BiGRU letter-to-sound model for unknown words) | ported to TypeScript (`src/frontend/`), including the Python behaviour it relies on (Unicode character classes of Python 3.12, `re` semantics, `str.lower`, numpy's float32 arithmetic in the letter-to-sound model); lexicon, weights and tables are repacked by `tools/build_frontend_data.py` (lexicon: sorted, prefix-compressed in blocks of 32, binary search) |
| Acoustic model (`model.safetensors`: Conformer encoder, duration predictor, prosody, decoder, 1-step MeanFlow) | exported to ONNX as three graphs (`tools/export_onnx.py`): tokens to durations, durations to flow start, one flow step |
| Flow noise (`torch.randn` with a seeded generator) | the same Mersenne Twister and Box–Muller in TypeScript (`src/worker/rng.ts`), so a seed gives the same noise as in PyTorch |
| Vocoder (`onnx/vocoder.onnx`) | unchanged |
| Downloads | every file the worker needs is stored gzip-compressed and inflated in the worker (`DecompressionStream`), whether or not the server compresses |
| Long text | split into sentences after phonemization, synthesized and played one after another (`src/worker/chunks.ts`) |

## Build and deploy

    ./build.sh                 # builds dist/ and installs it to /var/www/gottz.kartoffel
    BUILD_ONLY=1 ./build.sh    # dist/ only
    ./build.sh --help

Needs curl, [uv](https://github.com/astral-sh/uv) and Node.js with npm. `build.sh` downloads the
model repository at the commit pinned in `build.sh` (`UPSTREAM_REVISION`) and checks every file
against `upstream.sha256`; it creates `.venv/` (CPU-only PyTorch and the versions in
`tools/requirements.txt`) and `node_modules/` (versions in `package-lock.json`), and checks the
two onnxruntime-web files the page serves against the sha256 in `build.sh`. None of `upstream/`,
`.venv/`, `node_modules/`, `build/` or `dist/` is part of this repository.

Every file the worker loads carries the first 16 hex digits of its sha256 in its name; the worker
keeps them in Cache Storage, so a second visit downloads nothing and a new build never meets an
old copy. `DEPLOY_DIR` sets the install target; files of earlier builds are removed there.

The site is plain static files and works under this Content Security Policy (and without
`Cross-Origin-Opener-Policy: same-origin` / `Cross-Origin-Embedder-Policy: require-corp`, then
with one thread instead of several):

    default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self';
    font-src 'self'; connect-src 'self'; worker-src 'self'; media-src 'self' blob:;
    base-uri 'none'; form-action 'none'; frame-ancestors 'none'

Any content type works for the worker's files: they are `.gz` files that the worker fetches
and inflates itself (`DecompressionStream`); the server need not compress anything. The license
texts of what the page serves (this repository's MIT license, the front end's Apache-2.0 license
and notice, ONNX Runtime's license and third-party notices, which `build.sh` fetches from the
onnxruntime repository at the npm package's version and checks against pinned sha256) are copied
into `dist/` and linked from the page.

## Tests

`test/server.mjs` serves a directory with the production headers (`--no-isolation` drops
COOP/COEP). Browser tests use headless Chrome through a globally installed puppeteer:

    node test/server.mjs dist 8411 &
    node test/smoke.cjs http://127.0.0.1:8411/ out/       # CSP, hosts, UI path, WAV, keyboard, cache
    node test/voices.cjs http://127.0.0.1:8411/           # all 73 voices, all 8 emotions
    node test/emotions.cjs http://127.0.0.1:8411/         # an emotion changes the result, strength 0 does not
    node test/no-isolation.cjs http://127.0.0.1:8411/     # without COOP/COEP: one thread
    node test/narrow.cjs http://127.0.0.1:8411/ out/      # 375 px wide, touch, dark mode
    node test/parity-frontend.cjs http://127.0.0.1:8411/ test/corpus/dev.jsonl REF.jsonl
    node test/e2e.cjs http://127.0.0.1:8411/ out/e2e      # model-card samples, for test/e2e.py
    node test/ui.cjs http://127.0.0.1:8411/ out/          # Stopp, WAV button, example while speaking, Ctrl+Enter
    node test/tempo.cjs http://127.0.0.1:8411/            # real-time factor, 1/2/4 threads
    node test/chunks-node.mjs REF.jsonl                   # sentence split over real token sequences

`test/run-all.sh URL OUTDIR [--whisper MODEL]` runs all of them against one address, with the
Python references made first. Python side (in `.venv`; the word error rate needs
`faster-whisper`, which is not in `tools/requirements.txt`; it downloads the Whisper model once):

    python -I tools/reference_frontend.py upstream/model test/corpus/dev.jsonl REF.jsonl
    python -I test/parity-model.py upstream/model build/onnx test/corpus/dev.jsonl REF.jsonl out.json
    python -I test/e2e.py reference upstream/model build/onnx out/e2e-ref
    python -I test/e2e.py compare upstream/model out/e2e out/e2e-ref out.json [--whisper large-v3-turbo]
    python -I test/tempo.py upstream/model build/onnx out.json

`test/parity-frontend-node.mjs` runs the front-end parity in Node without a browser;
`test/lib/check-*.mjs` with `tools/{g2p,fuzz}_reference.py` and `tools/unicode_expect.py` check
the letter-to-sound model on 25 000 unknown words, 20 000 random texts and every Unicode code
point against Python. `test/proto/` holds the Pyodide variant of the front end that was measured
against the port (`test/proto/build-pyodide.sh`, `test/measure-app.cjs`,
`test/measure-frontend.cjs`).

`test/corpus/` holds two corpora made by `tools/make_corpus.py` from public-domain books
(Project Gutenberg) and generated sentences full of numbers, dates, units, abbreviations, symbols
and odd characters: `dev.jsonl` (2 919 texts) and `holdout.jsonl` (1 023 texts from other books,
kept away from the port while it was written).

## Measurements

All figures from one machine: Intel Xeon E-2176G (6 cores, 12 threads, 3.7 GHz), Linux,
headless Chrome 155, Python 3.12 with PyTorch 2.16 (CPU) and onnxruntime 1.32. The machine runs
other work at the same time (1-minute load average between 3 and 32 during the measurements), so
timings vary by a factor of up to two between runs; each figure names its spread or is a median.

**Front-end parity** (`test/parity-frontend.cjs`, in Chrome, against `tools/reference_frontend.py`):
`dev.jsonl` 2 919 texts, 209 673 tokens, 0 differences; `holdout.jsonl` 1 023 texts, 75 979
tokens, 0 differences; the same on <https://kartoffel.gottz.de/>. Error kinds (empty text,
nothing to pronounce) are compared too.

**Acoustic model** (`test/parity-model.py`, onnxruntime for Python against PyTorch):

| Check | Result | Gate |
|-------|--------|------|
| Durations, 2 866 token sequences (192 706 tokens), voices, emotions and strengths taking turns | 3 tokens one frame different (raw duration within 1e-5 of x.5, where rounding tips with any change of summation order) | listed, not gated |
| 64 cases (64 voices, 8 emotions, strength 0–1.5, 1 and 2 flow steps, 33 seeds): frame count | equal in 64 | equal |
| max \|mel difference\| before the vocoder | 3.2e-5 | ≤ 1e-3 (log-magnitude units, ≈ 0.01 dB) |
| f0, uv | max relative f0 difference 8.5e-7, max \|uv difference\| 9.2e-7 | – |
| signal after the PyTorch vocoder with identical vocoder noise | SNR 51.8–103.9 dB | ≥ 40 dB |
| upstream `vocoder.onnx` against `synthesize`, mean log-mel distance | 0.60 dB, while two runs of `synthesize` that differ only in the vocoder's own noise are 0.52 dB apart | ≤ 0.52 + 0.15 dB |

Storage: the published weights are fp16; stored as fp16 with fp32 arithmetic the graphs are
22.5 MB and match as above. fp32 storage (44.5 MB) gives the same numbers. Dynamic int8
quantization (12.1 MB) changes durations in 382 of 400 sequences and the frame count in 51 of 64
cases (log-mel distance 3.7 dB): not used.

**End to end in the browser** (`test/e2e.cjs` + `test/e2e.py`, the eight model-card samples,
seed 1234, on <https://kartoffel.gottz.de/>): tokens, durations, frame and sample counts equal
in 8 of 8; max \|mel difference\| 2.9e-5; mean log-mel distance to `synthesize` 0.47 dB (the
Python pipeline with the same graphs: 0.47 dB; `synthesize` against itself with other vocoder
noise: 0.43 dB). Whisper large-v3-turbo (faster-whisper, local) transcribes all eight browser
outputs and all eight `synthesize` outputs correctly: word error rate 0 % for both.

**Speed** (real-time factor = seconds of audio per second of computing, eight model-card
samples, `test/tempo.cjs` / `test/tempo.py`):

| | 1 thread | 2 threads | 4 threads |
|---|---|---|---|
| Chrome, this page | 3.9–5.0× | 5.6–8.3× | 10.7–12.2× (2.9× when the machine was busy) |
| Python, PyTorch `synthesize` | 15.2× | – | 31.2× |
| Python, onnxruntime, same graphs | 14.3× | – | 19.0× |

With one thread the vocoder takes 74 % of the time and its convolutions 71 % of the vocoder;
the same vocoder runs 3.1× slower in onnxruntime-web's WebAssembly (SIMD) than natively (1.41 s
against 0.46 s for 7.6 s of audio). Without cross-origin isolation (one thread) the first
two sentences after loading are computed at 4.6–4.8× and 4.8–5.1× real time.

**Loading** (local server compressing with gzip, median of three runs each, both variants measured
alternately, before the worker's files were stored compressed):

| | TypeScript port (shipped) | Original Python in Pyodide |
|---|---|---|
| open page → ready, empty cache | 1.8 s | 6.2 s |
| open page → ready, second visit | 0.9 s | 4.4 s |
| open page → first audio, empty cache / second visit | 2.5 s / 1.4 s | 6.9 s / 4.9 s |
| "Sprechen" → first audio, model loaded | 0.3–0.8 s | 0.3–0.7 s |
| memory of page and workers | 138 MB | 455 MB |
| bytes over the wire, first visit | 37.5 MB | 48.2 MB |

The page as shipped, on <https://kartoffel.gottz.de/> (requested from the same machine, so with
next to no network delay; median of three runs): ready after 2.4 s with an empty cache and 1.2 s
on a second visit; "Sprechen" right after ready gives the first audio 0.7 s / 0.5 s later (the
worker first finishes a warm-up sentence), later requests 0.4 s; 137 MB for page and workers. It
downloads 37.3 MB on the first visit (37.0 MB for the worker's files, compressed: runtime
3.8 MB, acoustic graphs 20.4 MB, vocoder 7.6 MB, lexicon and letter-to-sound model 5.2 MB; the
page itself 0.4 MB) and 6 KB on later visits.

## Deviations

- **Front end:** a TypeScript port instead of the original Python in Pyodide. Both give the same
  tokens on both corpora (Pyodide: 0 differences too); the port is ready 4.4 s sooner, uses
  a third of the memory and downloads 11 MB less (table above).
- **Three graphs instead of one model call**, so that the frame count (the sum of the predicted
  durations) is known before the flow noise is drawn. ONNX has no `Expm1` and `Log1p`;
  `exp(x) - 1` and `log(1 + x)` take their place.
- **Sentences:** the original synthesizes the whole text in one pass. The page phonemizes the
  whole text the same way, then cuts the tokens after `.`, `?`, `!` and `…` (with closing
  quotes and brackets), joins pieces with fewer than 20 phones to the next one, and cuts pieces
  longer than 300 tokens at the last clause mark or word boundary. Each piece gets
  `<bos>`/`<eos>` and is synthesized and normalized to a peak of 0.92 on its own. At a real
  sentence end that is what `synthesize` gives for the sentence alone; a dot the normalizer
  keeps (an unknown abbreviation such as "med.", "1.2.3") also ends a piece once it holds 20
  phones. `test/chunks-node.mjs` checks on both corpora that the pieces add up to the text.
- **Vocoder noise:** `vocoder.onnx` draws its noise (and random start phases for harmonics 2–9,
  whose weights are below 0.004 against 0.445 for the fundamental) inside the graph; it cannot
  be seeded from outside. The original's PyTorch vocoder draws unseeded noise too, so neither
  repeats a sentence bit for bit; the comparison above measures the difference against the
  original's own run-to-run spread. `vocoder.onnx` carries the fp32 weights of which
  `model.safetensors` holds the fp16 rounding.
- **Flow noise:** same Mersenne Twister and Box–Muller as torch's CPU generator, with
  transcendental functions in double precision; over 1.12 million values (7 seeds) they differ
  from torch (AVX2 build) by at most 1.7e-6, before the 0.08 noise scale.
- **WAV export:** 16-bit PCM, mono, 24 kHz, as `soundfile` writes by default; rounding to the
  nearest integer (halves away from zero) instead of libsndfile's rounding.

## Known limits

- Tested only in headless Chrome 155 on Linux. Firefox, Safari and real phones are not
  tested; the narrow-screen test emulates a 375 px touch screen. Nobody has listened to the
  output yet: the audio checks are measurements (mel distances, energy, Whisper transcripts).
- The first visit downloads 37 MB; the server does not compress, so the worker's files are
  stored compressed.
- With one thread the page computes about 4–5× faster than real time on the machine above,
  about a third of native speed; the WebAssembly convolutions of the vocoder are the cost.
- Durations can differ from PyTorch by one frame when a predicted duration lies within about
  1e-5 of x.5 (3 of 192 706 tokens in the sweep above).
- The emotions are the model's, and they are close to one another. Measured on the original in PyTorch
  (one sentence, strength 1.0, seed 1234, pitch by autocorrelation): against neutral the seven emotions
  move the median pitch by 10 % (median over the 73 voices; f voices 6 %, m voices 16 %, s voices 10 %)
  and the length by 3 to 5 %. On m10 all seven raise it (neutral 124 Hz, the others 140 to 155 Hz, sad
  included; the author's own samples show the same: 122 Hz neutral, 146 Hz sad, 158 Hz angry), and the
  seven lie within 7 to 10 % of one another (median per group). 15 voices answer by under 5 %, f01 by
  1.5 %; the page therefore starts on m10 (20 %), the original's default voice. The page and the original
  give the same audio for the same settings (above), so nothing of this is the port's.
- The letters f, m and s in the voice names group the voices as the model's config does; their
  meaning is not documented upstream, so the page does not name it.
- The port follows Python 3.12 (Unicode 15.0): `tables.json` carries Python's own character
  classes; only `String.prototype.normalize` comes from the browser, applied so that characters
  newer than Unicode 15.0 do not change the result (checked against Python on 20 000 random
  strings). A browser with Unicode older than 15.0 is not covered.
- The whole text is phonemized before the first piece is synthesized: 0.65 s for 20 000
  characters of book text (Node, same machine); the letter-to-sound model adds about 15 ms per
  unknown word, so a long text full of unknown words waits seconds for its first sentence.

## License

MIT (see `LICENSE`) for everything in this repository except `src/frontend/`: worker, page,
build, tools and tests.

`src/frontend/` is a translation of `dizione` and `tiny_voca.text` by Sebastian Bodza. The model
repository describes `dizione` as Apache-2.0, so the translation is under the Apache License 2.0
(`src/frontend/LICENSE`, origin and changes in `src/frontend/NOTICE`).

Not part of this repository and not covered by these licenses:

- Kartoffel-TinyVoca-v0.6 (model weights, vocoder, the `dizione` lexicon and letter-to-sound
  model, the illustration `kartoffel.webp`) by Sebastian Bodza, under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The page states the changes made
  (conversion to ONNX, repacked lexicon, front end ported to TypeScript).
- The pronunciations in the lexicon come, according to `dizione`, from the German Wiktionary
  (partly through [WikiPron](https://github.com/CUNY-CL/wikipron)); Wiktionary content is under
  CC BY-SA by the Wiktionary contributors. The lexicon file the page serves is a repacking of the
  upstream `lexicon.tsv` with the same entries; the page names this source and license.
- onnxruntime-web by Microsoft, MIT license.
- The corpus sentences taken from Project Gutenberg books (`test/corpus/`) are in the public
  domain.
