#!/usr/bin/env bash
# Builds dist/youflix-<version>.zip for the Chrome Web Store: only the files the
# extension needs (manifest, icons, src). Dev tools and fixtures stay out.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
OUT="dist/youflix-$VERSION.zip"
mkdir -p dist && rm -f "$OUT"
for f in src/content/*.js src/*.js src/popup/*.js; do node --check "$f"; done
zip -qr -X "$OUT" manifest.json icons src -x '*.DS_Store'
echo "$OUT ($(du -h "$OUT" | cut -f1))"; unzip -l "$OUT" | tail -1
