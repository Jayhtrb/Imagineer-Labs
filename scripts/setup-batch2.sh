#!/usr/bin/env bash
# Batch 2 verification/setup helper: Rigby2D + Explainer Video.
# The engines are vendored in vendor/batch2; this script checks the host and
# prints what is available. It changes nothing outside optional user prompts.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

fail=0
check() {
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then
    echo "  ok    $label"
  else
    echo "  MISS  $label"
    fail=1
  fi
}

echo "Batch 2 engines — host check"
echo "  repo: $ROOT"

echo
echo "Explainer Video (apps/web/vendor/batch2/explainer-video)"
check "runtime core/runtime/stage.js" test -f apps/web/vendor/batch2/explainer-video/core/runtime/stage.js
check "132 styles" test "$(find apps/web/vendor/batch2/explainer-video/styles -mindepth 2 -maxdepth 2 -name style.json | wc -l | tr -d ' ')" = "132"
check "three.module.js" test -f apps/web/vendor/batch2/explainer-video/node_modules/three/build/three.module.js
check "ffmpeg" command -v ffmpeg
check "ffprobe" command -v ffprobe

echo
echo "Rigby2D (vendor/batch2/rigby2d)"
check "CLI bin/rigby.js" test -f vendor/batch2/rigby2d/bin/rigby.js
# Rigby2D needs Node >= 20 and must be able to start its CLI. Node 26 on this
# host crashes the CLI with std::bad_alloc, so probe candidates and prefer a
# working Node 20/22/24 binary (override with RIGBY2D_NODE).
NODE_CANDIDATES=()
[ -n "${RIGBY2D_NODE:-}" ] && NODE_CANDIDATES+=("$RIGBY2D_NODE")
for d in "$HOME"/.nvm/versions/node/v22.* "$HOME"/.nvm/versions/node/v20.* "$HOME"/.nvm/versions/node/v24.*; do
  [ -x "$d/bin/node" ] && NODE_CANDIDATES+=("$d/bin/node")
done
[ -n "$(command -v node || true)" ] && NODE_CANDIDATES+=("$(command -v node)")
NODE_BIN=""
NODE_VER=""
for cand in "${NODE_CANDIDATES[@]}"; do
  ver="$("$cand" -v 2>/dev/null || true)"
  case "$ver" in
    v20.*|v21.*|v22.*|v23.*|v24.*|v25.*|v26.*) ;;
    *) continue ;;
  esac
  if "$cand" vendor/batch2/rigby2d/bin/rigby.js --help 2>/dev/null | grep -q "Rigby2D"; then
    NODE_BIN="$cand"; NODE_VER="$ver"; break
  fi
done
if [ -n "$NODE_BIN" ]; then
  echo "  ok    rigby CLI runs on node $NODE_VER ($NODE_BIN)"
  if [ "$NODE_VER" = "v26.6.0" ] || case "$NODE_VER" in v26.*) true;; *) false;; esac; then
    echo "  info  Node 26 may hit std::bad_alloc; set RIGBY2D_NODE explicitly in worker env if needed"
  fi
else
  echo "  MISS  no compatible node could run the rigby CLI (need Node 20/22/24; set RIGBY2D_NODE)"; fail=1
fi
if [ -d vendor/batch2/rigby2d/node_modules/playwright ]; then
  echo "  ok    optional Playwright installed (rigby render video path)"
else
  echo "  info  optional Playwright not installed — sprite sheets/skeleton exports work;"
  echo "        for \`rigby render\` run: (cd vendor/batch2/rigby2d && npm install && npx playwright install chromium)"
fi

echo
echo "Verification commands"
echo "  (cd packages/agent-tools && ./node_modules/.bin/vitest run src/__tests__/rigby2d.test.ts)"
echo "  (cd services/browser-renderer && ./node_modules/.bin/vitest run src/explainer.test.ts)"
echo "  (cd apps/web && ./node_modules/.bin/vitest run src/lib/production/creative-engines/html.test.ts)"
echo "  bash scripts/batch2/vendor-engines.sh   # re-vendor pinned upstream subsets (needs network)"

if [ "$fail" -ne 0 ]; then
  echo
  echo "Some checks failed; see docs/BATCH2_INTEGRATION.md." >&2
  exit 1
fi
echo
echo "Batch 2 host check passed."
