#!/usr/bin/env bash
# Run every test against one address, for both models, and write the outputs and a summary of exit codes.
#
#   test/run-all.sh URL OUTDIR [--whisper MODEL]
#
# Needs a finished ./build.sh (upstream/, build/onnx, .venv). Python references are made first.
set -uo pipefail
cd "$(dirname "$0")/.."

url=$1
v06="$1?model=v0.6"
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
    [ -s "$out/ref-$corpus.jsonl" ] || $PY tools/reference_frontend.py upstream/nano "test/corpus/$corpus.jsonl" "$out/ref-$corpus.jsonl" 2>> "$out/reference.log"
done
[ -s "$out/nano-ref/cases.json" ] || $PY test/nano.py reference upstream/nano build/onnx "$out/nano-ref" 2>> "$out/reference.log"
[ -s "$out/e2e-ref/07.json" ] || $PY test/e2e.py reference upstream/model build/onnx "$out/e2e-ref" 2>> "$out/reference.log"

# the page and the front end both models share
run models node test/models.cjs "$url"
run chunks-dev node test/chunks-node.mjs "$out/ref-dev.jsonl"
run chunks-holdout node test/chunks-node.mjs "$out/ref-holdout.jsonl"
run parity-frontend-dev node test/parity-frontend.cjs "$url" test/corpus/dev.jsonl "$out/ref-dev.jsonl" "$out/parity-frontend-dev.json"
run parity-frontend-holdout node test/parity-frontend.cjs "$url" test/corpus/holdout.jsonl "$out/ref-holdout.jsonl" "$out/parity-frontend-holdout.json"
run narrow node test/narrow.cjs "$url" "$out/narrow"

# Nano, the default
run nano-browser node test/nano.cjs "$url" "$out/nano-ref" "$out/nano"
run nano-compare $PY test/nano.py compare upstream/nano "$out/nano" "$out/nano-ref" "$out/nano.json" "${whisper[@]}"

# v0.6
run v06-e2e-browser node test/e2e.cjs "$v06" "$out/e2e"
run v06-e2e-compare $PY test/e2e.py compare upstream/model "$out/e2e" "$out/e2e-ref" "$out/e2e.json" "${whisper[@]}"

# both
for m in nano v06; do
    u=$url
    [ $m = v06 ] && u=$v06
    run $m-smoke node test/smoke.cjs "$u" "$out/$m-smoke"
    run $m-ui node test/ui.cjs "$u" "$out/$m-ui"
    run $m-voices node test/voices.cjs "$u" "$out/$m-voices.json"
    run $m-emotions node test/emotions.cjs "$u" "$out/$m-emotions.json"
    run $m-no-isolation node test/no-isolation.cjs "$u"
    run $m-tempo node test/tempo.cjs "$u" "$out/$m-tempo.json"
done
cat "$summary"
