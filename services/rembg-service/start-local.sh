#!/usr/bin/env bash
# Start the rembg background-removal service locally.
#
# Usage:
#   ./start-local.sh                 # http://0.0.0.0:8080
#   REMBG_PORT=8090 ./start-local.sh
#
# Model cache: rembg 2.x stores weights under $REMBG_HOME (default
# $XDG_DATA_HOME/rembg, then ~/.rembg). `isnet-general-use` is ~179 MB and is
# downloaded on first use. Pointing HOME at /tmp keeps the cache out of the
# sandboxed home directory on this host.
set -euo pipefail

cd "$(dirname "$0")"

PY="${PYTHON:-.venv311/bin/python}"
if [ ! -x "$PY" ]; then
  echo "Python environment not found at $PY." >&2
  echo "Create it with Python 3.11: python3.11 -m venv .venv311 && .venv311/bin/pip install -r requirements.txt" >&2
  exit 1
fi

export HOME="${REMBG_RUNTIME_HOME:-/tmp}"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-/tmp/cache}"
# This machine reaches PyPI and model downloads through the local HTTP proxy.
# Remove these two lines (or unset them) on a host with direct internet access.
export HTTP_PROXY="${HTTP_PROXY:-http://127.0.0.1:8899}"
export HTTPS_PROXY="${HTTPS_PROXY:-http://127.0.0.1:8899}"

exec "$PY" -m uvicorn main:app \
  --host "${REMBG_HOST:-0.0.0.0}" \
  --port "${REMBG_PORT:-8080}"
