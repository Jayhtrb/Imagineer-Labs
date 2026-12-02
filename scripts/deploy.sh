#!/usr/bin/env bash
# Imagineer Labs — production release helper.
#
# Applies database migrations and (optionally) deploys the web app. It never
# invents credentials: every step is skipped with a clear notice unless the
# required environment variables are present.
#
# Usage:
#   SUPABASE_ACCESS_TOKEN=… SUPABASE_PROJECT_REF=… SUPABASE_DB_PASSWORD=… \
#   VERCEL_TOKEN=… bash scripts/deploy.sh
#
# See docs/PRODUCTION.md §9 for the full runbook.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
notice() { printf '  - %s\n' "$*"; }
die() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

did_something=0

# ── Database ────────────────────────────────────────────────────────────────
say "Database (Supabase)"
if [[ -n "${SUPABASE_ACCESS_TOKEN:-}" && -n "${SUPABASE_PROJECT_REF:-}" ]]; then
  [[ -n "${SUPABASE_DB_PASSWORD:-}" ]] || die "SUPABASE_DB_PASSWORD is required to push migrations."
  notice "linking project ${SUPABASE_PROJECT_REF}"
  pnpm dlx supabase@2 link --project-ref "$SUPABASE_PROJECT_REF"
  notice "pushing migrations"
  pnpm dlx supabase@2 db push --password "$SUPABASE_DB_PASSWORD"
  did_something=1
else
  notice "skipped — set SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF (plus SUPABASE_DB_PASSWORD)."
fi

# ── Web app ─────────────────────────────────────────────────────────────────
say "Web app (Vercel)"
if [[ -n "${VERCEL_TOKEN:-}" ]]; then
  notice "deploying to production"
  pnpm dlx vercel@latest deploy --prod --yes --token "$VERCEL_TOKEN"
  did_something=1
else
  notice "skipped — set VERCEL_TOKEN (and run 'vercel link' once, or set VERCEL_ORG_ID/VERCEL_PROJECT_ID)."
fi

# ── Render worker ───────────────────────────────────────────────────────────
say "Render worker"
notice "build & run the image on an always-on ffmpeg host (see services/render-worker/Dockerfile):"
notice "  docker build -f services/render-worker/Dockerfile -t imagineer-render-worker ."
notice "  docker run --env-file services/render-worker/.env imagineer-render-worker"

say "Result"
if [[ "$did_something" -eq 0 ]]; then
  echo "Nothing was deployed because no deployment credentials were supplied."
  echo "Set the variables above and re-run. This is expected, not a failure."
else
  echo "Done. Verify https://<your-domain>/api/health returns {\"ok\":true}."
fi
