#!/bin/bash
# Rebuilds web/vendor/three-garage.js (only the parts of three.js the Garage uses). Run from the repo root.
set -e; V=${1:-0.187.0}; T=$(mktemp -d); R=$(pwd)
cd "$T" && npm pack "three@$V" -q >/dev/null && tar xzf three-*.tgz && mkdir -p node_modules && mv package node_modules/three
cp "$R/tools/three/entry.js" . && npx -y esbuild@0.24.0 entry.js --bundle --format=esm --minify --legal-comments=inline --outfile="$R/web/vendor/three-garage.js"
