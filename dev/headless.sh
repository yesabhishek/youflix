#!/usr/bin/env bash
# Starts a throwaway headless Brave (or Chrome) with this extension loaded and
# DevTools on :9333, for use with dev/cdp.mjs. Your normal browser profile is untouched.
#   ./dev/headless.sh [profile-dir]
set -euo pipefail
EXT="$(cd "$(dirname "$0")/.." && pwd)"
PROFILE="${1:-${TMPDIR:-/tmp}/youflix-headless}"
BIN="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
[ -x "$BIN" ] || BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
pkill -f -- "--remote-debugging-port=9333" 2>/dev/null || true
sleep 0.5
rm -rf "$PROFILE"; mkdir -p "$PROFILE"
exec "$BIN" --headless=new --user-data-dir="$PROFILE" --load-extension="$EXT" --disable-extensions-except="$EXT" \
  --disable-features=DisableLoadExtensionCommandLineSwitch --remote-debugging-port=9333 --no-first-run \
  --no-default-browser-check --autoplay-policy=no-user-gesture-required --window-size=1440,900 --lang=en-US about:blank
