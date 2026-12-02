# Architecture

## Goals

1. **Multi-tenant from day one.** Every piece of customer data belongs to a workspace.
2. **Database-enforced isolation.** Row Level Security is the security boundary; the UI and API
   are conveniences on top of it.
3. **Modular growth.** The web app, a future Python API and future rendering workers share one
   database and one set of domain rules without being coupled at the code level.

## Modules

```
          ┌──────────────────────┐        ┌──────────────────────────┐
Browser ─▶│ apps/web (Next.js)   │───────▶│ Supabase                 │
          │  proxy.ts (session)  │  anon  │  Auth (JWT)              │
          │  RSC + Server Actions│  key + │  PostgreSQL + RLS        │
          └──────────────────────┘  JWT   │  Storage (future)        │
                     │                    └──────────────────────────┘
                     │ (future) HTTPS + user JWT        ▲
                     ▼                                  │ service role (server-only)
          ┌──────────────────────┐   queue   ┌──────────┴───────────────┐
          │ services/api         │──────────▶│ services/render-worker   │
          │ FastAPI (future)     │           │ Python workers (future)  │
          └──────────────────────┘           └──────────────────────────┘
```

| Module                    | Responsibility                                                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `apps/web`                | UI, session handling, server-side data access under user JWT                                                    |
| `packages/shared`         | Roles, validation schemas, domain constants (no framework)                                                      |
| `packages/providers`      | AI provider catalog, adapters, pricing helpers (see [API_HUB.md](API_HUB.md))                                   |
| `packages/video-core`     | Renderer-independent composition model (see [VIDEO_ENGINE.md](VIDEO_ENGINE.md))                                 |
| `packages/video-react`    | React SVG frame components + preview Player                                                                     |
| `packages/video-renderer` | Server-side MP4/PNG rendering (resvg + ffmpeg)                                                                  |
| `packages/voice`          | Voice provider interface + adapters (see [VOICE_ENGINE.md](VOICE_ENGINE.md))                                    |
| `packages/director`       | AI Director schemas, prompts, operations, compiler (see [AI_DIRECTOR.md](AI_DIRECTOR.md))                       |
| `packages/code-mode`      | Code Mode: diagnostics, diff/merge, AI proposals, sandbox protocol (see [CODE_MODE.md](CODE_MODE.md))           |
| `packages/images`         | Provider-agnostic image generation, file validation, asset lifecycle (see [VISUAL_ASSETS.md](VISUAL_ASSETS.md)) |
| `supabase/migrations`     | Schema, RLS policies, DB functions — the source of truth                                                        |
| `services/api`            | (future) Long-running / heavy business logic, webhooks                                                          |
| `services/render-worker`  | (future) Video rendering jobs pulled from a queue                                                               |

### Web app internals (`apps/web/src`)

| Path                 | Purpose                                                                      |
| -------------------- | ---------------------------------------------------------------------------- |
| `proxy.ts`           | Next.js 16 proxy (formerly middleware): refreshes the session, guards routes |
| `app/(auth)`         | Login / signup pages + Server Actions                                        |
| `app/(app)`          | Authenticated app, wrapped in `AppShell`                                     |
| `app/auth/*`         | Auth callback (code exchange) and sign-out route handlers                    |
| `components/ui`      | Design-system primitives (Button, Card, Badge, Input, Logo)                  |
| `components/shell`   | Sidebar, mobile drawer, top bar, page header, empty state                    |
| `config/`            | Navigation and route-guard configuration                                     |
| `lib/supabase/`      | Browser, server and proxy Supabase clients + DB types                        |
| `lib/tenant.ts`      | Resolves the viewer, their workspaces and the active tenant                  |
| `lib/env.ts`         | Validated environment access                                                 |
| `app/sandbox/runner` | Account-free, network-less runner for sandboxed transform scripts (own CSP)  |
| `public/monaco/`     | Self-hosted Monaco editor, copied from `node_modules` at build (git-ignored) |

## Tenancy model

```
auth.users ─1:1─ profiles
workspaces ─1:N─ workspace_members ─N:1─ auth.users      role: viewer < member < admin < owner
workspaces ─1:N─ projects (example tenant-scoped table)
workspaces ─1:N─ api_credentials ─1:1─ api_credential_secrets (encrypted, no API access)
                                 ─1:N─ api_credential_models
workspaces ─1:N─ api_usage_events · api_hub_settings
projects   ─1:N─ video_compositions ─1:N─ render_jobs (spec snapshot) → storage renders/<ws>/…
projects   ─1:N─ voice_characters · narration_segments ─1:N─ voice_generations → storage voice/<ws>/…
projects   ─1:N─ director_sessions ─1:N─ director_versions (immutable) ; approved → video_compositions
video_compositions (revision) ─1:N─ composition_checkpoints (immutable snapshot of each replaced revision)
workspaces ─1:N─ assets (library: uploads + generated files, private bucket "assets")
projects   ─1:N─ visual_assets (candidates; lifecycle) ─N:1─ visual_generation_attempts ; ─1:N─ visual_asset_events (audit)
```

- **Sign-up** fires `private.handle_new_user()`, which creates the profile and a personal
  workspace owned by the new user.
- **Additional workspaces** are created through the `public.create_workspace(name, slug)` RPC,
  which atomically inserts the workspace and the owner membership.
- **Authorization helpers** live in the non-exposed `private` schema as `SECURITY DEFINER`
  functions (`is_workspace_member`, `has_workspace_role`, `shares_workspace_with`) so policies
  avoid recursive RLS evaluation.
- **Invariant:** a workspace always keeps at least one owner (enforced by trigger).
- **Active workspace** is chosen per request in `lib/tenant.ts` (cookie
  `il_active_workspace`, falling back to the first membership). Selecting a workspace never grants
  access — RLS still checks membership on every query.

### Adding a new tenant-scoped table

1. Add a migration under `supabase/migrations/` with a `workspace_id uuid not null references
public.workspaces(id) on delete cascade` column and an index on it.
2. `enable row level security` and add policies using `private.is_workspace_member(workspace_id)`
   / `private.has_workspace_role(workspace_id, '<role>')`.
3. Grant the needed privileges to `authenticated` only.
4. Add assertions to `supabase/rls-tests/` and run `pnpm db:test`.
5. Regenerate `apps/web/src/lib/supabase/database.types.ts`.

## Request flow

1. `proxy.ts` refreshes the Supabase session cookie and redirects anonymous users away from
   protected routes (`config/routes.ts`).
2. The `(app)` layout calls `getViewerContext()` (request-cached), which loads the user, their
   memberships and the active workspace — all under the user's JWT.
3. Pages query Supabase with the server client; RLS filters rows to the user's tenants.

## Future services

- **`services/api` (FastAPI):** will verify Supabase JWTs (JWKS) on each request and use the
  user's token for RLS-scoped queries; the service-role key only for trusted system jobs.
- **`services/render-worker`** (implemented, Node): consumes `render_jobs` via service-role RPCs,
  writes outputs to Supabase Storage under `workspace_id/`-prefixed paths, and reports progress.
- Both read the same `supabase/migrations` schema; Python domain models should mirror
  `packages/shared` (roles, slug rules).

## Code execution policy

Compositions are declarative data that renderers interpret; nothing in them is evaluated. User
and AI-generated **code** never runs on the application server or render workers. Optional
transform scripts in Code Mode run only in the browser, inside an opaque-origin sandboxed iframe
and worker with a no-network CSP and time and size limits. Their JSON output is validated like any
other untrusted input. See [CODE_MODE.md](CODE_MODE.md#security-boundaries) for the boundaries,
threat model and the isolation design required for any future server-side execution.
