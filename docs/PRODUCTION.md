# Production readiness

Deployment runbook for the Imagineer Labs web app and its render worker. This
documents what to configure and how the moving parts fit together; it never
contains real URLs, keys, or credentials.

## 1. Environment variables — web app

Copy `apps/web/.env.example` and set these on the host. `NEXT_PUBLIC_*` values
are inlined at build time, so they must be present **when building**.

| Variable                                                                  | Purpose                                                                 | Exposure               |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------- |
| `NEXT_PUBLIC_SITE_URL`                                                    | Base URL for auth redirects / email links                               | Public                 |
| `NEXT_PUBLIC_SUPABASE_URL`                                                | Supabase project URL                                                    | Public                 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`                                           | Supabase anon / publishable key                                         | Public (RLS-protected) |
| `CREDENTIALS_ENCRYPTION_KEYS`                                             | API Hub key ring (AES-256-GCM)                                          | **Server-only secret** |
| `ASSET_INTEGRITY_KEYS`                                                    | Signs/verifies uploaded & generated assets                              | **Server-only secret** |
| `SUPABASE_SERVICE_ROLE_KEY`                                               | Not used by the web app; reserved for trusted workers                   | **Server-only secret** |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`                                      | Stable Server Action closure key (multi-instance)                       | **Server-only secret** |
| `API_HUB_ALLOW_PRIVATE_ENDPOINTS`                                         | Keep `false` in production (SSRF guard)                                 | Server-only            |
| `DIRECTOR_MOCK_PROVIDER` / `VOICE_MOCK_PROVIDER` / `IMAGES_MOCK_PROVIDER` | Keep unset (off in production) unless staging needs deterministic mocks | Server-only            |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET`                             | Billing (required only for paid plans)                                  | **Server-only secret** |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`                                      | Stripe Checkout/Portal client SDK                                       | Public                 |

Never prefix `SUPABASE_SERVICE_ROLE_KEY`, `CREDENTIALS_ENCRYPTION_KEYS`,
`ASSET_INTEGRITY_KEYS`, or the Stripe secrets with `NEXT_PUBLIC_`.

## 2. Environment variables — render worker

Copy `services/render-worker/.env.example` and set these on the worker host.

| Variable                    | Purpose                                                   | Notes                              |
| --------------------------- | --------------------------------------------------------- | ---------------------------------- |
| `SUPABASE_URL`              | Supabase project URL                                      | Required                           |
| `SUPABASE_SERVICE_ROLE_KEY` | Service-role key (trusted process)                        | **Secret** — trusted infra only    |
| `RENDER_WORKER_ID`          | Stable worker identity                                    | Defaults to `<hostname>-<pid>`     |
| `RENDER_POLL_INTERVAL_MS`   | Poll cadence                                              | Default `3000`                     |
| `RENDER_STALE_SECONDS`      | Reclaims jobs whose worker stopped heart-beating          | Default `900`                      |
| `RENDER_ASSET_HOSTS`        | Comma-separated HTTPS hosts for remote image/audio assets | Leave empty to block remote assets |
| `RENDER_PROBE_REFERENCES`   | Also probe imported reference videos                      | Default `true`                     |
| `FFMPEG_PATH`               | Path to `ffmpeg` if not on `PATH`                         | Optional                           |

## 3. Supabase auth redirect URLs

In **Supabase → Authentication → URL Configuration**:

1. Set the Site URL to your production origin (the `NEXT_PUBLIC_SITE_URL` value).
2. Add these to the redirect allow-list:
   - `https://<your-domain>/auth/callback`
   - `http://localhost:3000/auth/callback` (for local development)

The app also uses the `/invite/<token>` route for accepting workspace
invitations: unauthenticated visitors are redirected to
`/login?next=/invite/<token>` and returned after sign-in.

## 4. Storage buckets & policies

Buckets and their RLS policies are created by the migrations — no manual bucket
setup is required. The relevant buckets are:

- `renders` — MP4 / poster / subtitle outputs (video engine).
- `voice` — generated narration audio (voice engine).
- `assets` — uploaded and generated visual assets.
- `references` — imported reference videos (analyzer).

All access is scoped to workspace members via the `private.is_workspace_member`
helper, and object paths are namespaced under `<workspace_id>/…`.

## 5. Render worker — run & deploy

The worker is a trusted Node process (`services/render-worker`) that polls
`render_jobs` and turns queued jobs into files:

```
loop:
  claim_render_job(worker_id)   ← oldest queued / stale job, FOR UPDATE SKIP LOCKED
  validate spec (video-core)    → invalid: fail_render_job(retry = false)
  renderVideo (video-renderer)
    every ~1s: progress update  → canceled/reassigned → abort
  upload to renders/<workspace_id>/<job_id>.*
  complete_render_job(...)
  on transient error: fail_render_job(retry = true)  (max 3 attempts)
```

Requirements: Node 22 and `ffmpeg` with `libx264` on `PATH` (or `FFMPEG_PATH`).
Run with `pnpm --filter @imagineer/render-worker start`. Scale horizontally —
`SKIP LOCKED` hands each job to exactly one worker; each worker renders one job
at a time. Logs are JSON lines; `SIGINT`/`SIGTERM` requeue the in-flight job.

## 6. Plan limits & enforcement

Plan limits are defined in `apps/web/src/lib/usage/plans.ts` and enforced by
`apps/web/src/lib/usage/service.ts` (`assertWithinPlan`):

| Tier  | Projects  | Renders / month | AI generations / month |
| ----- | --------- | --------------- | ---------------------- |
| Free  | 3         | 10              | 50                     |
| Pro   | 20        | 100             | 1000                   |
| Scale | unlimited | unlimited       | unlimited              |

Enforcement is in the application layer (render requests, project creation, and
every model-generating entry point — Director operations, the Video Analyzer and
the Virality Lab) and is mirrored by the database's hard backstops (e.g. the max
active render jobs check). Limits read the workspace's tier from the
`get_workspace_plan` RPC, which defaults to `free` when no `workspace_plans` row
exists.

## 7. Billing (Stripe)

Billing is optional and required only for paid plans. Integration points:

- `public.workspace_plans` holds the workspace's `tier`, `status`,
  `stripe_customer_id`, and `stripe_subscription_id`.
- The plan tier is surfaced through `get_workspace_plan(uuid)` and drives the
  limits in §6.
- A webhook is the trusted path to mutate `workspace_plans` when a Stripe
  checkout/subscription changes state.

Two secrets are required to enable billing:

- `STRIPE_SECRET_KEY` — server-side key for Checkout / Portal / subscription APIs.
- `STRIPE_WEBHOOK_SECRET` — signs webhook payloads so the plan-update handler can
  verify events.

A third value, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, is the public key for the
client SDK and is safe to expose.

## 8. Monitoring & error handling

- Liveness probe: `GET /api/health` returns `{ "ok": true, "time": … }` with no
  auth — point load balancer / uptime checks at it.
- Error boundaries: `(app)/error.tsx`, `app/error.tsx`, and `app/global-error.tsx`
  render friendly fallbacks; `global-error` renders its own document.
- Server actions return structured `{ ok, error, nonce }` state and never leak
  internals; unexpected errors are logged server-side and surfaced as a generic
  message.
- Render worker logs are JSON lines (`render.claimed`, `render.succeeded`,
  `render.failed`, …) — ship them to your log aggregator.

## 9. Deploy from scratch

These steps require accounts/credentials that must be supplied by the owner of the
deployment. Nothing here is automated in the repository.

### Credentials required

| Purpose            | What to supply                                                   |
| ------------------ | ---------------------------------------------------------------- |
| Supabase project   | Project URL, anon/publishable key, service-role key, project ref |
| Vercel (web host)  | A Vercel account linked to the GitHub repo (or a `VERCEL_TOKEN`) |
| Render worker host | Any Docker/Node host with ffmpeg (Fly, Railway, Render, a VM…)   |
| Billing (optional) | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                     |

### 1. Database

```bash
pnpm dlx supabase link --project-ref <ref>
pnpm dlx supabase db push            # applies all migrations
```

Register the asset-integrity key in the DB (the same id/secret you set as
`ASSET_INTEGRITY_KEYS`):

```bash
pnpm asset-integrity-key --apply-remote <connection-string>
```

### 2. Auth redirects

In Supabase → Authentication → URL Configuration set the Site URL and add
`https://<your-domain>/auth/callback` to the redirect allow-list (§3).

### 3. Web app (Vercel)

1. Import `Jayhtrb/Imagineer-Labs` into Vercel; Vercel reads `vercel.json`.
2. Set every variable from §1 (server-only secrets included) in the project's
   environment settings — `NEXT_PUBLIC_*` values must exist at build time.
3. Deploy. Confirm `https://<your-domain>/api/health` returns `{ "ok": true }`.

### 4. Render worker

```bash
docker build -f services/render-worker/Dockerfile -t imagineer-render-worker .
docker run --env-file services/render-worker/.env imagineer-render-worker
```

Deploy that image to any always-on host with ffmpeg (§5). It needs only
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.

### 5. Verify

Register a user, create a project, run the AI Director to a storyboard, generate
narration and an image, render an MP4, and download it. Projects and assets must
stay private to their workspace.
