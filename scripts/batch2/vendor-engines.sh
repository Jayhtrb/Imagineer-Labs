#!/usr/bin/env bash
# Re-vendors the pinned Batch 2 engine subsets into vendor/batch2.
# Upstream commits:
#   doorlessai/explainer-video  47369c4ae24036b039a5edf14ee260b03a516355 (MIT)
#   jaisurya-dev-art/rigby2d    d073a787bac5f4545b0e7baf3172d0ae1a1256b7 (MIT OR Apache-2.0)
# three.js 0.170.0 (MIT) is fetched from the npm registry for the Explainer demos.
#
# Network access is required. Set HTTPS_PROXY/HTTP_PROXY if your host needs a proxy.
# Nothing restricted is copied: Rigby2D demo content (branding/) is excluded.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VENDOR="$ROOT/vendor/batch2"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

EXPLAINER_COMMIT="47369c4ae24036b039a5edf14ee260b03a516355"
RIGBY_COMMIT="d073a787bac5f4545b0e7baf3172d0ae1a1256b7"
THREE_VERSION="0.170.0"

echo "→ cloning explainer-video @ $EXPLAINER_COMMIT"
git clone --quiet https://github.com/doorlessai/explainer-video.git "$TMP/explainer-video"
git -C "$TMP/explainer-video" checkout --quiet "$EXPLAINER_COMMIT"

echo "→ cloning rigby2d @ $RIGBY_COMMIT"
git clone --quiet https://github.com/jaisurya-dev-art/rigby2d.git "$TMP/rigby2d"
git -C "$TMP/rigby2d" checkout --quiet "$RIGBY_COMMIT"

echo "→ fetching three@$THREE_VERSION"
curl -fsSL -o "$TMP/three.tgz" "https://registry.npmjs.org/three/-/three-${THREE_VERSION}.tgz"
tar -xzf "$TMP/three.tgz" -C "$TMP"

rm -rf "$VENDOR/explainer-video" "$VENDOR/rigby2d"
mkdir -p "$VENDOR/explainer-video/core/runtime" "$VENDOR/explainer-video/styles"
cp "$TMP/explainer-video/LICENSE" "$TMP/explainer-video/package.json" "$VENDOR/explainer-video/"
cp "$TMP"/explainer-video/core/runtime/*.js "$VENDOR/explainer-video/core/runtime/"
for d in "$TMP"/explainer-video/styles/*/; do
  name="$(basename "$d")"
  [ -f "$d/style.json" ] || continue
  mkdir -p "$VENDOR/explainer-video/styles/$name/demo"
  cp "$d/style.json" "$VENDOR/explainer-video/styles/$name/style.json"
  [ -f "$d/STYLE.md" ] && cp "$d/STYLE.md" "$VENDOR/explainer-video/styles/$name/STYLE.md"
  cp "$d/demo/index.html" "$VENDOR/explainer-video/styles/$name/demo/index.html"
done
mkdir -p "$VENDOR/explainer-video/node_modules/three/build" \
  "$VENDOR/explainer-video/node_modules/three/examples/jsm/geometries" \
  "$VENDOR/explainer-video/node_modules/three/examples/jsm/utils" \
  "$VENDOR/explainer-video/node_modules/three/examples/jsm/objects"
cp "$TMP/package/build/three.module.js" "$VENDOR/explainer-video/node_modules/three/build/three.module.js"
cp "$TMP/package/LICENSE" "$TMP/package/package.json" "$VENDOR/explainer-video/node_modules/three/"
cp "$TMP/package/examples/jsm/geometries/RoundedBoxGeometry.js" "$VENDOR/explainer-video/node_modules/three/examples/jsm/geometries/"
cp "$TMP/package/examples/jsm/utils/BufferGeometryUtils.js" "$VENDOR/explainer-video/node_modules/three/examples/jsm/utils/"
cp "$TMP/package/examples/jsm/objects/MarchingCubes.js" "$VENDOR/explainer-video/node_modules/three/examples/jsm/objects/"

# Rigby2D: CLI/core/MCP/editor source only. Demos (branding/) are NOT copied.
mkdir -p "$VENDOR/rigby2d/src"
cp -R "$TMP/rigby2d/bin" "$VENDOR/rigby2d/bin"
for dir in cli core mcp editor webgl; do
  cp -R "$TMP/rigby2d/src/$dir" "$VENDOR/rigby2d/src/$dir"
done
# Exclude editor demo-source modules and demo/community art (never product content).
rm -f "$VENDOR/rigby2d/src/editor/demos.js" \
  "$VENDOR/rigby2d/src/editor/demo-sources-remote.js" \
  "$VENDOR/rigby2d/src/editor/demo-sources-bundled.js" \
  "$VENDOR/rigby2d/src/editor/demoui.js"
rm -rf "$VENDOR/rigby2d/src/editor/whatsnew"
cp "$TMP/rigby2d/package.json" "$TMP/rigby2d/LICENSE-MIT" "$TMP/rigby2d/LICENSE-APACHE" \
  "$TMP/rigby2d/README.md" "$TMP/rigby2d/TRADEMARKS.md" "$VENDOR/rigby2d/"
cp "$TMP/rigby2d/branding/DEMO-LICENSE.md" "$VENDOR/rigby2d/DEMO-LICENSE.md"

echo "✓ vendored: $(du -sh "$VENDOR/explainer-video" | cut -f1) explainer-video, $(du -sh "$VENDOR/rigby2d" | cut -f1) rigby2d"
echo "Run bash scripts/setup-batch2.sh to verify."
