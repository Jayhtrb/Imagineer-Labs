#!/usr/bin/env bash
# Applies supabase/migrations to a throwaway local Postgres (with a minimal
# Supabase auth stub) and runs the tenant-isolation tests in supabase/rls-tests.
# Requires PostgreSQL server binaries (initdb, pg_ctl) on PATH or in
# /usr/lib/postgresql/<version>/bin. For full-fidelity testing use the
# Supabase CLI: `pnpm dlx supabase start && pnpm dlx supabase db reset`.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if ! command -v initdb >/dev/null 2>&1; then
  PG_BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)"
  if [[ -z "${PG_BIN}" ]]; then
    echo "PostgreSQL server binaries not found; skipping migration tests." >&2
    exit 1
  fi
  export PATH="${PG_BIN}:${PATH}"
fi

WORKDIR="$(mktemp -d)"
PORT="${PGTEST_PORT:-55432}"
cleanup() {
  pg_ctl -D "${WORKDIR}/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "${WORKDIR}"
}
trap cleanup EXIT

# initdb refuses to run as root; drop to the postgres user when needed.
RUN=()
if [[ "$(id -u)" == "0" ]]; then
  chown -R postgres "${WORKDIR}" 2>/dev/null || { echo "Run as a non-root user." >&2; exit 1; }
  RUN=(sudo -u postgres env "PATH=${PATH}")
fi

${RUN[@]+"${RUN[@]}"} initdb -D "${WORKDIR}/data" -U postgres --auth=trust >/dev/null
${RUN[@]+"${RUN[@]}"} pg_ctl -D "${WORKDIR}/data" -o "-p ${PORT} -k ${WORKDIR} -c listen_addresses=''" -l "${WORKDIR}/pg.log" -w start >/dev/null

PSQL=(psql -h "${WORKDIR}" -p "${PORT}" -U postgres -v ON_ERROR_STOP=1 -q -P pager=off -o /dev/null)

"${PSQL[@]}" -d postgres -f "${ROOT}/supabase/rls-tests/stubs/supabase_roles_stub.sql"

# Each test file gets a fresh database so fixtures never interfere.
for test in "${ROOT}"/supabase/rls-tests/*.sql; do
  name="$(basename "${test}" .sql)"
  db="t_${name}"
  "${PSQL[@]}" -d postgres -c "create database ${db}"
  "${PSQL[@]}" -d "${db}" -f "${ROOT}/supabase/rls-tests/stubs/supabase_auth_stub.sql"
  for migration in "${ROOT}"/supabase/migrations/*.sql; do
    "${PSQL[@]}" -d "${db}" -f "${migration}"
  done
  echo "→ ${name} (migrations: $(ls "${ROOT}"/supabase/migrations/*.sql | wc -l))"
  "${PSQL[@]}" -d "${db}" -f "${test}"
done
