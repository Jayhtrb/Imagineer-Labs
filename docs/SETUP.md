# Setup

## Prerequisites

- Node.js **≥ 20.9** (22 LTS recommended — see `.nvmrc`)
- pnpm **10** (`corepack enable` picks up the pinned version)
- For local Supabase: Docker + the Supabase CLI (`pnpm dlx supabase …` works without a global install)
- For video rendering: `ffmpeg` with libx264 (`sudo apt-get install ffmpeg`, `brew install ffmpeg`)

## 1. Install

```bash
pnpm install
```

## 2. Configure environment variables

```bash
cp apps/web/.env.example apps/web/.env.local
```

| Variable                          | Where to find it                                                                                                            | Exposure                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `NEXT_PUBLIC_SITE_URL`            | Your app URL (`http://localhost:3000` locally)                                                                              | Public                                    |
| `NEXT_PUBLIC_SUPABASE_URL`        | Supabase → Project Settings → API → Project URL                                                                             | Public                                    |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`   | Supabase → Project Settings → API → anon / publishable key                                                                  | Public (RLS-protected)                    |
| `CREDENTIALS_ENCRYPTION_KEYS`     | `pnpm generate:encryption-key` (API Hub key ring)                                                                           | **Server-only secret**                    |
| `API_HUB_ALLOW_PRIVATE_ENDPOINTS` | `false` (set `true` only to test local LLM/voice servers)                                                                   | Server-only                               |
| `VOICE_MOCK_PROVIDER`             | unset = on in development, off in production; `true`/`false` to force                                                       | Server-only                               |
| `DIRECTOR_MOCK_PROVIDER`          | unset = on in development, off in production; `true`/`false` to force                                                       | Server-only                               |
| `IMAGES_MOCK_PROVIDER`            | unset = on in development, off in production; `true`/`false` to force                                                       | Server-only                               |
| `IMAGES_LIVE_PROVIDERS`           | unset = every connected provider is live; `openai`, `gemini` (comma-separated) restricts; `none` turns real image calls off | Server-only                               |
| `ASSET_INTEGRITY_KEYS`            | `pnpm asset-integrity-key` (register the same key in the database; `--apply-local` for dev)                                 | **Server-only secret**                    |
| `SUPABASE_SERVICE_ROLE_KEY`       | Supabase → Project Settings → API → service_role                                                                            | **Server-only — not used by the web app** |

Never commit `.env.local` (all `.env*` files except `.env.example` are git-ignored). Never prefix
the service-role key with `NEXT_PUBLIC_`.

Without Supabase variables the app still runs in development with a warning banner and
authentication disabled; in production, protected routes redirect to `/login`.

## 3a. Option A — local Supabase (recommended for development)

```bash
pnpm dlx supabase start        # starts Postgres, Auth, REST in Docker; applies migrations
pnpm dlx supabase status       # prints API URL and anon key → paste into .env.local
pnpm dev
```

Reset the database (re-runs migrations and `supabase/seed.sql`):

```bash
pnpm dlx supabase db reset
```

Email confirmation is disabled locally (`supabase/config.toml`), so sign-up logs you in directly.

## 3b. Option B — hosted Supabase project

1. Create a project at supabase.com.
2. Link and push the schema:
   ```bash
   pnpm dlx supabase link --project-ref <your-project-ref>
   pnpm dlx supabase db push
   ```
3. In **Authentication → URL Configuration** set the Site URL and add
   `https://<your-domain>/auth/callback` (and `http://localhost:3000/auth/callback` for dev) to
   the redirect allow-list.
4. Copy the project URL and anon key into `.env.local`.

## 4. Run

```bash
pnpm dev          # http://localhost:3000
```

`pnpm dev` and `pnpm build` first copy the pinned Monaco editor into `apps/web/public/monaco/`
(git-ignored), so Code Mode never loads code from a CDN. `DIRECTOR_MOCK_PROVIDER` also controls
the offline Code Mode assistant.

## Video rendering (optional)

```bash
pnpm render:demo                                   # renders out/demo.mp4 without Supabase
cp services/render-worker/.env.example services/render-worker/.env
# set SUPABASE_SERVICE_ROLE_KEY (local: `pnpm dlx supabase status`)
pnpm --filter @imagineer/render-worker start       # processes "Render MP4" requests from the app
```

See [VIDEO_ENGINE.md](VIDEO_ENGINE.md).

## Quality checks

```bash
pnpm check        # prettier --check, eslint, tsc, vitest
pnpm build        # production build
pnpm db:test      # migrations + RLS tenant-isolation tests on a throwaway Postgres
```

End-to-end check of Code Mode (real Chromium; needs Playwright, `psql`, the local Supabase stack and
the app running with `DIRECTOR_MOCK_PROVIDER=true`):

```bash
pnpm e2e:code-mode
```

`pnpm db:test` needs PostgreSQL server binaries (`initdb`, `pg_ctl`). It uses a minimal stub of
Supabase's `auth` schema; for full fidelity use `supabase db reset` against the local stack.

## Database types

After changing migrations, regenerate the TypeScript types:

```bash
pnpm dlx supabase gen types typescript --local > apps/web/src/lib/supabase/database.types.ts
```

## Deployment notes

- The web app deploys to any Node host that supports Next.js (e.g. Vercel). Set the same
  environment variables in the host's settings — `NEXT_PUBLIC_*` values are inlined at build
  time, so they must be present when building.
- Apply migrations with `supabase db push` (or in CI) before deploying code that depends on them.
- Keep the security headers in `next.config.ts`: every route except `/sandbox/*` sends
  `X-Frame-Options: DENY`. The sandbox runner sets its own CSP (`frame-ancestors 'self'`, no
  network) and must stay excluded from the auth proxy (`src/proxy.ts`). If you add a site-wide CSP,
  exclude `/sandbox/runner` from it and allow `/monaco/` scripts and workers (`blob:`) for the
  editor.
