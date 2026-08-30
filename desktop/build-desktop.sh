#!/usr/bin/env bash
# =============================================================================
# OPERATION SANDSTORM — desktop .exe packaging pipeline (no Wine required)
#
# Produces a portable Windows x64 Electron build and drops a ready-to-share
# zip into public/downloads/OperationSandstorm-win64.zip
#
#   [1/8] resolve Electron version
#   [2/8] isolated workspace (/tmp/sandstorm-desktop) — dev server untouched
#   [3/8] copy source + node_modules
#   [4/8] next build (standalone) inside the copy
#   [5/8] bundle MP relay + Electron main/preload
#   [6/8] fetch prebuilt electron win32-x64 (reuses @electron/get cache)
#   [7/8] assemble portable app folder (resources/app + README)
#   [8/8] inject icon/version via resedit (pure JS) → zip → public/downloads
#
# Usage:  bash desktop/build-desktop.sh
#         ELECTRON_VERSION=44.0.0 bash desktop/build-desktop.sh
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="${WORKDIR:-/tmp/sandstorm-desktop}"
APP_NAME="OperationSandstorm"
ZIP_NAME="OperationSandstorm-win64.zip"

echo "==> [1/8] resolving Electron version"
if [ -z "${ELECTRON_VERSION:-}" ]; then
  ELECTRON_VERSION="$(curl -s https://registry.npmjs.org/electron/latest | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).version')"
fi
echo "    electron ${ELECTRON_VERSION}"

echo "==> [2/8] isolated workspace: ${WORK}"
rm -rf "$WORK"
mkdir -p "$WORK/app" "$WORK/dist" "$ROOT/public/downloads"

echo "==> [3/8] copying source (dev server untouched)"
rsync -a \
  --exclude node_modules \
  --exclude .next \
  --exclude dist \
  --exclude 'public/downloads' \
  --exclude dev.log \
  --exclude server.log \
  --exclude worklog.md \
  --exclude tool-results \
  --exclude db \
  --exclude desktop \
  "$ROOT/" "$WORK/app/"
# Turbopack refuses symlinks pointing outside the workspace root — physical copy
echo "    copying node_modules (physical — Turbopack rejects out-of-root symlinks)"
cp -a "$ROOT/node_modules" "$WORK/app/node_modules"

echo "==> [4/8] next build (standalone) — inside the copy only"
cd "$WORK/app"
NEXT_TELEMETRY_DISABLED=1 bun run build
STANDALONE="$WORK/app/.next/standalone"
[ -f "$STANDALONE/server.js" ] || { echo "standalone server.js missing"; exit 1; }

echo "==> [5/8] bundling MP relay + Electron shell"
bunx esbuild "$ROOT/mini-services/game-server/index.ts" \
  --bundle --platform=node --format=cjs \
  --outfile="$STANDALONE/game-server.cjs"
cp "$ROOT/desktop/main.js" "$ROOT/desktop/preload.js" "$STANDALONE/"
node -e '
const fs = require("fs");
const pkg = {
  name: "operation-sandstorm",
  productName: "Operation Sandstorm",
  version: "1.0.0",
  description: "Operation Sandstorm — offline-capable desktop FPS",
  main: "main.js",
  author: "Task Force 141"
};
fs.writeFileSync(process.argv[1], JSON.stringify(pkg, null, 2));
' "$STANDALONE/package.json"

echo "==> [6/8] fetching electron win32-x64 v${ELECTRON_VERSION}"
ELECTRON_ZIP="$(find "$HOME/.cache/electron" "$HOME/.electron" -name "electron-v${ELECTRON_VERSION}-win32-x64.zip" 2>/dev/null | head -1 || true)"
if [ -z "${ELECTRON_ZIP:-}" ] || [ ! -f "$ELECTRON_ZIP" ]; then
  echo "    not cached — downloading from GitHub releases"
  curl -sL --retry 3 -o "$WORK/electron-win32-x64.zip" \
    "https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}/electron-v${ELECTRON_VERSION}-win32-x64.zip"
  ELECTRON_ZIP="$WORK/electron-win32-x64.zip"
fi
echo "    using $(basename "$ELECTRON_ZIP") ($(du -h "$ELECTRON_ZIP" | cut -f1))"

echo "==> [7/8] assembling portable app folder"
rm -rf "$WORK/electron-src"
mkdir -p "$WORK/electron-src"
python3 -m zipfile -e "$ELECTRON_ZIP" "$WORK/electron-src/"
DIST_DIR="$WORK/dist/${APP_NAME}-win32-x64"
rm -rf "$DIST_DIR"
mv "$WORK/electron-src" "$DIST_DIR"
mv "$DIST_DIR/electron.exe" "$DIST_DIR/${APP_NAME}.exe"
# our app replaces the default_app — Electron prefers resources/app/
rm -f "$DIST_DIR/resources/default_app.asar"
mkdir -p "$DIST_DIR/resources/app"
cp -a "$STANDALONE/." "$DIST_DIR/resources/app/"
cp "$ROOT/desktop/README-WIN.txt" "$DIST_DIR/"

echo "==> [8/8] injecting icon + version metadata (pure JS, no wine)"
mkdir -p "$WORK/resedit-env"
cd "$WORK/resedit-env"
[ -f package.json ] || echo '{}' > package.json
bun add resedit@1 > /dev/null 2>&1
NODE_PATH="$WORK/resedit-env/node_modules" node "$ROOT/desktop/edit-exe-resources.js" \
  "$DIST_DIR/${APP_NAME}.exe" "$ROOT/desktop/icon.ico"

echo "    zipping portable build"
cd "$WORK/dist"
rm -f "$ROOT/public/downloads/$ZIP_NAME"
zip -qr9 "$ROOT/public/downloads/$ZIP_NAME" "${APP_NAME}-win32-x64"

echo ""
echo "DONE — portable .exe package:"
ls -lh "$DIST_DIR/${APP_NAME}.exe" | awk '{print "    exe: " $5 "  " $9}'
ls -lh "$ROOT/public/downloads/$ZIP_NAME" | awk '{print "    zip: " $5 "  " $9}'
