#!/usr/bin/env bash
# Build Kartoffel-TinyVoca-Nano v0.3.3 and Kartoffel-TinyVoca-v0.6 (SebastianBodza) for the browser
# and deploy them.
set -euo pipefail

usage() {
    cat <<'EOF'
Usage: ./build.sh [--help]

Fetches the two model repositories at the pinned revisions (files checked against
upstream-nano.sha256 and upstream.sha256), exports the acoustic model of v0.6 to
ONNX (Nano's are published; its vocoder gets a float64 phase), packs the German front-end data, bundles page and worker, writes the site to dist/ and installs it to
$DEPLOY_DIR.

Environment:
  BUILD_ONLY=1     build dist/ only, do not install
  DEPLOY_DIR       install target (default /var/www/gottz.kartoffel)
  PYTHON_VERSION   Python for the build venv (default 3.12)

Needs curl, uv, Node.js with npm. upstream/, .venv/, node_modules/, build/ and
dist/ are not part of this repository; the first run creates them.
EOF
}

case "${1:-}" in
    -h|--help) usage; exit 0 ;;
    "") ;;
    *) usage >&2; exit 2 ;;
esac

NANO_REPO=SebastianBodza/Kartoffel-TinyVoca-Nano
NANO_REVISION=fe5ae11e83c24ca3f5fd30f23a6337f861838108 # v0.3.3
# v0.6 was published as Kartoffel-TinyVoca-v0.6 and moved here on 2026-12-21, same weights and code
UPSTREAM_REPO=SebastianBodza/Kartoffel-TinyVoca-Small
UPSTREAM_REVISION=8999dbabae6f518ec075b91fc05e408ffce8c69a
DEPLOY_DIR=${DEPLOY_DIR:-/var/www/gottz.kartoffel}
PYTHON_VERSION=${PYTHON_VERSION:-3.12}

# onnxruntime-web 1.31.1 from npm (package-lock.json pins the tarball's integrity);
# the two files the page serves are checked once more here.
ORT_VERSION=1.31.1
ORT_LICENSE_SHA256=2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c
ORT_NOTICES_SHA256=143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3
ORT_WASM_SHA256=4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d
ORT_MJS_SHA256=30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3

cd "$(dirname "$0")"

# 1. upstream model repositories at the pinned revisions
fetch_model() { # REPO REVISION SHA256-FILE TARGET-DIR
    local sum file target
    while read -r sum file; do
        target="$4/$file"
        if [ -f "$target" ] && echo "$sum  $target" | sha256sum -c --status; then
            continue
        fi
        mkdir -p "$(dirname "$target")"
        curl -fsSL --retry 3 -o "$target.part" "https://huggingface.co/$1/resolve/$2/$file"
        mv "$target.part" "$target"
        echo "$sum  $target" | sha256sum -c --status || { echo "checksum mismatch: $1 $file" >&2; exit 1; }
    done < "$3"
}
fetch_model "$NANO_REPO" "$NANO_REVISION" upstream-nano.sha256 upstream/nano
fetch_model "$UPSTREAM_REPO" "$UPSTREAM_REVISION" upstream.sha256 upstream/model
printf '%s %s\n' "$NANO_REPO" "$NANO_REVISION" "$UPSTREAM_REPO" "$UPSTREAM_REVISION" > upstream/REVISION
# the page has one front end for both models: their dizione and tiny_voca must be the same files
if ! diff -rq -x __pycache__ upstream/nano/src upstream/model/src; then
    echo "the models' text front ends differ: src/frontend/ serves only one" >&2
    exit 1
fi

# license and third-party notices of ONNX Runtime at the version of onnxruntime-web (the npm
# package ships neither); served with the page
mkdir -p upstream/onnxruntime-$ORT_VERSION
while read -r sum file; do
    target="upstream/onnxruntime-$ORT_VERSION/$file"
    if [ -f "$target" ] && echo "$sum  $target" | sha256sum -c --status; then
        continue
    fi
    curl -fsSL --retry 3 -o "$target.part" \
        "https://raw.githubusercontent.com/microsoft/onnxruntime/v$ORT_VERSION/$file"
    mv "$target.part" "$target"
    echo "$sum  $target" | sha256sum -c --status || { echo "checksum mismatch: onnxruntime $file" >&2; exit 1; }
done <<EOF2
$ORT_LICENSE_SHA256 LICENSE
$ORT_NOTICES_SHA256 ThirdPartyNotices.txt
EOF2

# 2. Python tools (ONNX export, front-end data)
if [ ! -x .venv/bin/python ]; then
    uv venv -q --python "$PYTHON_VERSION" .venv
    uv pip install -q --python .venv/bin/python \
        --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple \
        --index-strategy unsafe-best-match -r tools/requirements.txt
fi
PY=".venv/bin/python -I"

rm -rf build dist
mkdir -p build
$PY tools/export_onnx.py upstream/model build/onnx
$PY tools/nano_vocoder.py upstream/nano build/onnx/nano-vocoder.onnx
$PY tools/build_frontend_data.py upstream/model build/frontend

# 3. JavaScript: runtime from npm, page and worker bundled with esbuild
if [ ! -d node_modules/onnxruntime-web ]; then
    npm ci --ignore-scripts --no-audit --no-fund
fi
echo "$ORT_WASM_SHA256  node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm" | sha256sum -c --quiet
echo "$ORT_MJS_SHA256  node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs" | sha256sum -c --quiet
npx --no-install tsc --noEmit -p .
node tools/build_web.mjs --onnx build/onnx --upstream upstream/model --nano upstream/nano --frontend build/frontend --out dist
cp upstream/REVISION dist/UPSTREAM_REVISION
ls -l dist

if [ "${BUILD_ONLY:-0}" = 1 ]; then
    echo "built dist/ (not installed)"
    exit 0
fi

# 4. install; files from an earlier build (content-hashed names) are removed afterwards
install -d -m 755 "$DEPLOY_DIR"
install -m 644 dist/* "$DEPLOY_DIR"/
for old in "$DEPLOY_DIR"/*; do
    name=$(basename "$old")
    if [[ "$name" =~ ^[a-z0-9-]+\.[0-9a-f]{16}\.[a-z0-9]+(\.gz)?$ ]] && [ ! -e "dist/$name" ]; then
        rm -f "$old"
    fi
done
echo "installed to $DEPLOY_DIR"
