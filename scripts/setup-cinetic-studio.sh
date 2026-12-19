#!/usr/bin/env bash
# Create the local Python environment used by the Cinetic Studio skill
# (.agents/skills/cinetic-studio). Requires Python 3.10+ and FFmpeg/ffprobe.
#
#   bash scripts/setup-cinetic-studio.sh
#
# On hosts that reach PyPI through an HTTP proxy, export HTTP_PROXY/HTTPS_PROXY first.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SKILL="$ROOT/.agents/skills/cinetic-studio"
VENV="$ROOT/.venv-cinetic"

if [ ! -f "$SKILL/SKILL.md" ]; then
  echo "Cinetic Studio skill not found at $SKILL" >&2
  exit 1
fi

PY="${CINETIC_PYTHON:-}"
if [ -z "$PY" ]; then
  for candidate in python3.11 python3.12 python3.10 python3; do
    if command -v "$candidate" >/dev/null 2>&1 && \
      "$candidate" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null; then
      PY="$candidate"
      break
    fi
  done
fi
if [ -z "$PY" ]; then
  echo "Python 3.10+ not found. Set CINETIC_PYTHON=/path/to/python and retry." >&2
  exit 1
fi

if [ ! -x "$VENV/bin/python" ]; then
  "$PY" -m venv "$VENV"
fi
"$VENV/bin/python" -m pip install --no-input numpy scipy skia-python uharfbuzz opencv-python-headless

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "Warning: ffmpeg is not on PATH; Cinetic Studio needs FFmpeg (libx264) and ffprobe for MP4 renders." >&2
fi
if ! command -v ffprobe >/dev/null 2>&1; then
  echo "Warning: ffprobe is not on PATH; Cinetic Studio review tools need it." >&2
fi

echo "Cinetic Studio environment ready: $VENV/bin/python"
echo "Run a tool: $VENV/bin/python .agents/skills/cinetic-studio/scripts/fx_preview.py --sheet out/FX.png"
