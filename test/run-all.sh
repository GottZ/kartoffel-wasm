#!/usr/bin/env bash
# Run every test against one address and write the outputs and a summary of exit codes.
#
#   test/run-all.sh URL OUTDIR [--whisper MODEL]
#
# Needs a finished ./build.sh (upstream/, build/onnx, .venv). Python references are made first.
set -uo pipefail
cd "$(dirname "$0")/.."

url=$1
out=$2
whisper=()
if [ "${3:-}" = --whisper ]; then whisper=(--whisper "$4"); fi
mkdir -p "$out"
PY=".venv/bin/python -I"
summary="$out/summary.txt"
: > "$summary"

run() {
    local name=$1
    shift
    local started=$(date -u +%s)
    "$@" > "$out/$name.log" 2>&1
    local rc=$?
    echo "$name rc=$rc $(( $(date -u +%s) - started ))s" | tee -a "$summary"
}

for corpus in dev holdout; do
    [ -s "$out/ref-$corpus.jsonl" ] || $PY tools/reference_frontend.py upstream/model "test/corpus/$corpus.jsonl" "$out/ref-$corpus.jsonl" 2>> "$out/reference.log"
done
[ -s "$out/e2e-ref/07.json" ] || $PY test/e2e.py reference upstream/model build/onnx "$out/e2e-ref" 2>> "$out/reference.log"

run smoke node test/smoke.cjs "$url" "$out/smoke"
run ui node test/ui.cjs "$url" "$out/ui"
run chunks-dev node test/chunks-node.mjs "$out/ref-dev.jsonl"
run chunks-holdout node test/chunks-node.mjs "$out/ref-holdout.jsonl"
run parity-frontend-dev node test/parity-frontend.cjs "$url" test/corpus/dev.jsonl "$out/ref-dev.jsonl" "$out/parity-frontend-dev.json"
run parity-frontend-holdout node test/parity-frontend.cjs "$url" test/corpus/holdout.jsonl "$out/ref-holdout.jsonl" "$out/parity-frontend-holdout.json"
run e2e-browser node test/e2e.cjs "$url" "$out/e2e"
run e2e-compare $PY test/e2e.py compare upstream/model "$out/e2e" "$out/e2e-ref" "$out/e2e.json" "${whisper[@]}"
run voices node test/voices.cjs "$url" "$out/voices.json"
run emotions node test/emotions.cjs "$url" "$out/emotions.json"
run no-isolation node test/no-isolation.cjs "$url"
run narrow node test/narrow.cjs "$url" "$out/narrow"
run tempo node test/tempo.cjs "$url" "$out/tempo.json"
cat "$summary"
