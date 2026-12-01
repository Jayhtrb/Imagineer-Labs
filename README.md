# Imagineer Labs

Multi-tenant SaaS platform for creative teams. This repository is a **modular monorepo**: the
Next.js web app ships today; a Python FastAPI backend and video-rendering workers will slot in
alongside it later.

> **Status:** platform foundation + Universal API Hub. Authentication, workspaces (tenants), roles,
> row-level security, the application shell and encrypted multi-provider API key management are in
> place. Video generation is **not** implemented yet.

## Stack

| Layer     | Technology                                                    |
| --------- | ------------------------------------------------------------- |
| Web app   | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4 |
| Auth & DB | Supabase Auth + PostgreSQL with Row Level Security            |
| Shared    | `@imagineer/shared` — framework-agnostic domain rules (zod)   |
| Tooling   | pnpm workspaces, ESLint 9, Prettier, Vitest, GitHub Actions   |
| Future    | `services/api` (FastAPI), `services/render-worker` (Python)   |

## Repository layout

```
apps/
  web/                    Next.js application (UI, auth, server actions)
packages/
  shared/                 Shared TypeScript domain types & validation (roles, workspaces)
  providers/              AI provider catalog + adapters (connection tests, model discovery, pricing)
services/
  api/                    Placeholder — future FastAPI backend
  render-worker/          Placeholder — future video-rendering workers
supabase/
  config.toml             Supabase CLI local-dev config
  migrations/             SQL migrations (source of truth for the schema)
  rls-tests/              Tenant-isolation tests run against a throwaway Postgres
docs/                     Architecture, setup and design-system docs
scripts/                  Repo tooling (migration test runner)
```

## Quick start

```bash
corepack enable                       # provides pnpm (version pinned in package.json)
pnpm install
cp apps/web/.env.example apps/web/.env.local   # then fill in Supabase values
pnpm dev                              # http://localhost:3000
```

Full instructions, including running Supabase locally: **[docs/SETUP.md](docs/SETUP.md)**.

## Scripts

| Command          | What it does                                          |
| ---------------- | ----------------------------------------------------- |
| `pnpm dev`       | Start the web app in development mode                 |
| `pnpm build`     | Production build of all packages                      |
| `pnpm lint`      | ESLint across the workspace                           |
| `pnpm typecheck` | TypeScript `--noEmit` across the workspace            |
| `pnpm test`      | Vitest unit/component tests                           |
| `pnpm format`    | Prettier write (`format:check` to verify)             |
| `pnpm check`     | Format check + lint + typecheck + tests               |
| `pnpm db:test`   | Apply migrations to a temp Postgres and run RLS tests |

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — modules, tenancy model, request flow, future services
- [Setup](docs/SETUP.md) — local development, environment variables, deployment notes
- [Design system](docs/DESIGN_SYSTEM.md) — brand tokens, components and usage rules
- [API Hub](docs/API_HUB.md) — providers, encryption, isolation, usage & cost tracking

## Security

- No credentials are committed. All secrets come from environment variables; templates live in
  `.env.example` files.
- Provider API keys are encrypted server-side (AES-256-GCM) and never returned to the browser —
  see [docs/API_HUB.md](docs/API_HUB.md).
- Only the Supabase **anon/publishable** key is used by the web app. The **service-role** key is
  reserved for trusted backend services and must never be exposed to the browser.
- Tenant isolation is enforced in PostgreSQL via RLS, not only in application code.
