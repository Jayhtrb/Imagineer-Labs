# services/api — FastAPI backend (planned)

Placeholder for the future Python FastAPI service. Nothing here is deployed yet.

## Intended responsibilities

- Heavy or long-running business logic that doesn't belong in Next.js server actions.
- Webhooks (billing, third-party integrations).
- Enqueuing render jobs for `services/render-worker`.

## Conventions to follow when implementing

- **Auth:** verify the Supabase JWT from the `Authorization: Bearer` header using the project's
  JWKS endpoint. Forward the user's token to Supabase/Postgres so RLS applies.
- **Service-role key:** only for trusted system jobs; read from `SUPABASE_SERVICE_ROLE_KEY`, never
  logged, never returned to clients.
- **Tenancy:** every request is scoped to a `workspace_id`; check membership via RLS or the
  `private.has_workspace_role` helpers — never trust a client-supplied workspace alone.
- **Schema:** the database schema is owned by `supabase/migrations`; do not run ORM auto-migrations.
- **Layout suggestion:** `pyproject.toml` (uv), `app/main.py`, `app/routers/`, `app/deps/auth.py`,
  `tests/`, with ruff + mypy + pytest.

See `.env.example` for the variables the service is expected to read.
