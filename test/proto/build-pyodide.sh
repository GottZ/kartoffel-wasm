#!/usr/bin/env bash
# Build the Pyodide variant of the page (front end = the original Python in Pyodide) into
# build/proto-pyodide, for test/measure-app.cjs. Needs a finished ./build.sh run (build/onnx).
# The numpy wheel comes from the Pyodide release mirror and is checked against the sha256 in
# the pyodide npm package's pyodide-lock.json.
set -euo pipefail
cd "$(dirname "$0")/../.."

PYODIDE=node_modules/pyodide
NUMPY=numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl
WORK=build/proto-pyodide-files
rm -rf "$WORK" build/proto-pyodide
mkdir -p "$WORK/extra" "$WORK/frontend"

want=$(node -e "console.log(require('./$PYODIDE/pyodide-lock.json').packages.numpy.sha256)")
curl -fsSL -o "$WORK/extra/$NUMPY" "https://cdn.jsdelivr.net/pyodide/v$(node -p "require('./$PYODIDE/package.json').version")/full/$NUMPY"
echo "$want  $WORK/extra/$NUMPY" | sha256sum -c --quiet
cp "$PYODIDE"/{pyodide.mjs,pyodide.asm.mjs,pyodide.asm.wasm,python_stdlib.zip,pyodide-lock.json} "$WORK/extra/"

(cd upstream/model && find src -type f -not -path '*/__pycache__/*' | sort | zip -q -9 -X "../../$WORK/frontend/lexicon.bin" -@)
printf '\0' > "$WORK/frontend/g2p.bin"
printf '{}' > "$WORK/frontend/tables.json"

node tools/build_web.mjs --onnx build/onnx --upstream upstream/model --nano upstream/nano --frontend "$WORK/frontend" \
    --frontend-module test/proto/frontend-pyodide.ts --extra "$WORK/extra" --out build/proto-pyodide
