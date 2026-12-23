#!/usr/bin/env bash
# Install the Batch 1 external backends into .tools/ (gitignored, worker-host only):
#   - Hermes Agent (MIT)                    -> .tools/hermes/.venv (Python 3.14)
#   - CLI-Anything Blender harness (see licensing notes) -> .venv-agent
#   - Baku (GPL-3.0-or-later)               -> NOT auto-installed; platform-dependent external tool
#
# Run from the repo root:  bash scripts/setup-batch1.sh
# Network on this host may need HTTP_PROXY/HTTPS_PROXY=http://127.0.0.1:8899
# (set them in the environment; the script itself does not hardcode a proxy).
#
# This script never pushes, deploys, or touches the database. It does not apply
# migrations. Baku is never vendored or redistributed by Imagineer.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HERMES_COMMIT="7350dfaa5d297deac53a7cc9c274d915e80b2bca"
CLI_ANYTHING_COMMIT="34f519533bc175d2fe287ab8316b0dd99bb9cc43"

say() { printf '\n== %s ==\n' "$*"; }

# ── Hermes Agent ────────────────────────────────────────────────────────────
if [ "${SKIP_HERMES:-0}" != "1" ]; then
  say "Hermes Agent (MIT)"
  H_DIR="$ROOT/.tools/hermes"
  if [ ! -d "$H_DIR/upstream/.git" ]; then
    mkdir -p "$H_DIR"
    git clone https://github.com/NousResearch/hermes-agent.git "$H_DIR/upstream"
    git -C "$H_DIR/upstream" checkout "$HERMES_COMMIT"
  fi
  if [ ! -x "$H_DIR/.venv/bin/python" ]; then
    UV_CACHE_DIR="${UV_CACHE_DIR:-/tmp/uv-cache}" uv venv --python 3.14 "$H_DIR/.venv"
  fi
  # Upstream pins cryptography==50.0.2, which has no macOS x86_64 wheel.
  OVERRIDE_ARGS=()
  if [ "$(uname -s)-$(uname -m)" = "Darwin-x86_64" ]; then
    printf 'cryptography==48.0.1\n' > "$H_DIR/crypto-override.txt"
    OVERRIDE_ARGS=(--overrides "$H_DIR/crypto-override.txt")
  fi
  UV_CACHE_DIR="${UV_CACHE_DIR:-/tmp/uv-cache}" uv pip install \
    --python "$H_DIR/.venv/bin/python" "${OVERRIDE_ARGS[@]}" -e "$H_DIR/upstream"
  # MCP client support is an optional Hermes extra; required for mcp_servers tools.
  UV_CACHE_DIR="${UV_CACHE_DIR:-/tmp/uv-cache}" uv pip install \
    --python "$H_DIR/.venv/bin/python" "mcp==2.3.0" "httpx2==2.18.1" "starlette==1.10.0"
  "$H_DIR/.venv/bin/hermes" --version || true
  echo "Hermes installed at $H_DIR/.venv (source: $H_DIR/upstream @ $HERMES_COMMIT)."
  echo "The adapter runs Hermes' AIAgent directly (no gateway/launchd); the CLI gateway"
  echo "path is optional and requires a working launchd/systemd + user passwd entry."
fi

# ── CLI-Anything (Blender harness only) ─────────────────────────────────────
if [ "${SKIP_CLI_ANYTHING:-0}" != "1" ]; then
  say "CLI-Anything Blender harness"
  C_DIR="$ROOT/.tools/cli-anything"
  if [ ! -d "$C_DIR/.git" ]; then
    mkdir -p "$ROOT/.tools"
    git clone --filter=blob:none --sparse https://github.com/HKUDS/CLI-Anything.git "$C_DIR"
    git -C "$C_DIR" sparse-checkout set blender
    git -C "$C_DIR" checkout "$CLI_ANYTHING_COMMIT"
  fi
  PY311="${CLI_ANYTHING_PYTHON:-}"
  if [ -z "$PY311" ]; then
    for candidate in python3.11 python3.12 python3.10 python3; do
      if command -v "$candidate" >/dev/null 2>&1; then PY311="$candidate"; break; fi
    done
  fi
  if [ -z "$PY311" ]; then
    echo "Python 3.10+ is required for the CLI-Anything harness." >&2
    exit 1
  fi
  if [ ! -x "$ROOT/.venv-agent/bin/python" ]; then
    "$PY311" -m venv "$ROOT/.venv-agent"
  fi
  # --no-build-isolation avoids fetching build backends; deps are already small/wheels.
  "$ROOT/.venv-agent/bin/python" -m pip install --no-build-isolation click prompt-toolkit
  "$ROOT/.venv-agent/bin/python" -m pip install --no-build-isolation -e "$C_DIR/blender/agent-harness"
  "$ROOT/.venv-agent/bin/cli-anything-blender" --help >/dev/null
  if ! command -v blender >/dev/null 2>&1; then
    echo "Warning: Blender (>= 4.2) is not on PATH; CLI-Anything Blender commands need it." >&2
  else
    echo "Blender: $(blender --version 2>/dev/null | head -1)"
  fi
  echo "CLI-Anything Blender harness installed in $ROOT/.venv-agent @ $CLI_ANYTHING_COMMIT."
fi

# ── Baku (external GPL tool; never vendored) ────────────────────────────────
say "Baku (headless Blender 5.3, GPL-3.0-or-later)"
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64|Linux-amd64|Darwin-arm64|Windows-x64|MINGW64_NT-*|MSYS_NT-*)
    echo "Baku can be installed on this platform from the signed release:"
    echo "  curl -fsSL https://anoma.ly/release/baku/cli/stable/install | sh"
    echo "Then set IMAGINEER_BAKU_BIN=/path/to/current/bin/ba and BAKU_RUNTIME_DIR/.env."
    ;;
  *)
    echo "Baku has no build for $(uname -s) $(uname -m); supported: Linux x86_64, macOS Apple Silicon, Windows x64."
    echo "Baku remains unavailable on this host. Use a supported worker (or the optional Baku MCP service there)."
    ;;
esac

# ── Worker environment reminder ─────────────────────────────────────────────
say "Worker environment (render-worker / production worker)"
cat <<EOF
BATCH1_BRIDGE_COMMAND=$ROOT/services/render-worker/node_modules/.bin/tsx
BATCH1_BRIDGE_SCRIPT=$ROOT/services/batch1-bridge/src/index.ts
IMAGINEER_REPO_ROOT=$ROOT
IMAGINEER_HERMES_BIN=$ROOT/.tools/hermes/.venv/bin/hermes
IMAGINEER_HERMES_PYTHON=$ROOT/.tools/hermes/.venv/bin/python
IMAGINEER_CLI_ANYTHING_BLENDER_BIN=$ROOT/.venv-agent/bin/cli-anything-blender
# Optional: IMAGINEER_BAKU_BIN, IMAGINEER_BAKU_GPU, IMAGINEER_HERMES_TOOLSETS,
# IMAGINEER_HERMES_MAX_TURNS, IMAGINEER_AGENT_WORKSPACE_ROOT
# Required for Hermes-provider routing + artifact persistence on the worker:
#   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, CREDENTIALS_ENCRYPTION_KEYS
EOF
echo "Setup complete. See docs/BATCH1_INTEGRATION.md for MCP connector presets and limits."
