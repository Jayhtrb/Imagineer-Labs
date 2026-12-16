# Imagineer Labs

Multi-tenant SaaS platform for creative teams. This repository is a **modular monorepo**: the
Next.js web app ships today; a Python FastAPI backend and video-rendering workers will slot in
alongside it later.

> **Status:** platform foundation, Universal API Hub, the Programmatic Video Engine, the Voice
> Engine, the AI Director, Code Mode, the Visual Asset Studio, the Video Analyzer, and the Skill
> Library & Virality Lab. An idea becomes concepts, hooks, a storyboard and narration (any LLM
> connected through the API Hub, or the offline director), is reviewed and approved, and compiles
> to a validated composition that is rendered to MP4 by workers — only when a person asks for it.
> Reference videos can be imported and analyzed into production guidance; hooks, scripts and
> storyboards can be scored in the Virality Lab; reusable skills and templates live in the Skill
> Library. Compositions are edited in Creative Mode or Code Mode with revision history and
> rollback.

## Stack

| Layer     | Technology                                                         |
| --------- | ------------------------------------------------------------------ |
| Web app   | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4      |
| Auth & DB | Supabase Auth + PostgreSQL with Row Level Security                 |
| Shared    | `@imagineer/shared` — framework-agnostic domain rules (zod)        |
| Tooling   | pnpm workspaces, ESLint 9, Prettier, Vitest, GitHub Actions        |
| Video     | React → SVG → resvg → FFmpeg; Node render worker; Supabase Storage |
| Future    | `services/api` (FastAPI)                                           |

## Repository layout

```
apps/
  web/                    Next.js application (UI, auth, server actions)
packages/
  shared/                 Shared TypeScript domain types & validation (roles, workspaces)
  providers/              AI provider catalog + adapters (connection tests, model discovery, pricing)
  video-core/             Composition schema, timeline, animation, transitions, subtitles, synth audio
  video-react/            React SVG frame components + browser preview Player
  video-renderer/         Server MP4/PNG renderer (resvg + ffmpeg), bundled Inter font
  voice/                  Provider-agnostic TTS: ElevenLabs, OpenAI-compatible/self-hosted, Sarvam AI, mock
  director/               AI Director: briefs, concepts, storyboards, review, compiler → composition JSON
  code-mode/              Code Mode: diagnostics, diff/merge, AI change proposals, browser sandbox protocol
  images/                 Provider-agnostic image generation: requests, capabilities, validation, lifecycle
services/
  api/                    Placeholder — future FastAPI backend
  render-worker/          Node worker: claims render jobs, renders MP4, uploads to Storage
supabase/
  config.toml             Supabase CLI local-dev config
  migrations/             SQL migrations (source of truth for the schema)
  rls-tests/              Tenant-isolation tests run against a throwaway Postgres
docs/                     Architecture, setup and design-system docs
e2e/                      End-to-end scenarios (Playwright, against the running app)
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

| Command              | What it does                                                   |
| -------------------- | -------------------------------------------------------------- |
| `pnpm dev`           | Start the web app in development mode                          |
| `pnpm build`         | Production build of all packages                               |
| `pnpm lint`          | ESLint across the workspace                                    |
| `pnpm typecheck`     | TypeScript `--noEmit` across the workspace                     |
| `pnpm test`          | Vitest unit/component tests                                    |
| `pnpm format`        | Prettier write (`format:check` to verify)                      |
| `pnpm check`         | Format check + lint + typecheck + tests                        |
| `pnpm db:test`       | Apply migrations to a temp Postgres and run RLS tests          |
| `pnpm director:demo` | Offline idea → storyboard → narrated MP4 (writes to `out/`)    |
| `pnpm e2e:code-mode` | Code Mode end-to-end scenario (needs the app + local Supabase) |

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — modules, tenancy model, request flow, future services
- [Setup](docs/SETUP.md) — local development, environment variables, deployment notes
- [Design system](docs/DESIGN_SYSTEM.md) — brand tokens, components and usage rules
- [API Hub](docs/API_HUB.md) — providers, encryption, isolation, usage & cost tracking
- [Video engine](docs/VIDEO_ENGINE.md) — schema, rendering pipeline, render queue, worker
- [Voice engine](docs/VOICE_ENGINE.md) — providers, takes, timeline audio, ducking
- [AI Director](docs/AI_DIRECTOR.md) — workflow, model fallback, versions, approval, compiler
- [Visual Asset Studio](docs/VISUAL_ASSETS.md) — image providers, asset lifecycle, approvals,
  storage security, provenance, usage
- [Code Mode](docs/CODE_MODE.md) — editor, AI assistant, sandbox, revisions, security & threat model
- [Video Analyzer](docs/VIDEO_ANALYZER.md) — reference import, structural probe, creative insights,
  production guidance
- [Skills & Virality Lab](docs/SKILLS_VIRALITY.md) — reusable skills, templates, virality scoring
- [Production](docs/PRODUCTION.md) — deployment runbook, billing, plan limits, monitoring
- [Production orchestrator (P0)](docs/PRODUCTION_ORCHESTRATOR.md) — persisted multi-stage production, capability registry, resumable execution
- [Capability intelligence (P1)](docs/CAPABILITY_INTELLIGENCE.md) — catalogue, evaluation gate, intent-to-blueprint planning
- [Autonomous production runtime (P2)](docs/AUTONOMOUS_PRODUCTION_RUNTIME.md) — background worker, reliability, budgets, fallbacks, real QA, live UI
- [Production hardening (P2.1)](docs/PRODUCTION_HARDENING_P21.md) — provider safety, budget carryover/planning/retries/re-plan, permission isolation, duration compliance, image fallback E2E
- [Capability expansion — Wave 1](docs/WAVE1_CAPABILITY_EXPANSION.md) — Huashu Art Motion, Papercraft, Line Art Animation and HyperFrames as production capabilities with mixed render assembly
- [AI Browser Studio — Wave 1.2](docs/WAVE1_2_AI_BROWSER_STUDIO.md) — persistent versioned browser projects, AI Agent inspect/repair/autopilot, interactive editor and `browser.studio` production capability
- [ADR 0001](docs/decisions/0001-video-rendering-engine.md) — why not Remotion (licensing)

## Security

- No credentials are committed. All secrets come from environment variables; templates live in
  `.env.example` files.
- Provider API keys are encrypted server-side (AES-256-GCM) and never returned to the browser —
  see [docs/API_HUB.md](docs/API_HUB.md).
- Only the Supabase **anon/publishable** key is used by the web app. The **service-role** key is
  reserved for trusted backend services and must never be exposed to the browser.
- Tenant isolation is enforced in PostgreSQL via RLS, not only in application code.
- User and AI-generated code never runs on the server: compositions are data, and optional
  transform scripts run only in an isolated, network-less browser sandbox — see
  [docs/CODE_MODE.md](docs/CODE_MODE.md#security-boundaries).


## Wave 1.3

- [Production Intelligence, Creative Quality & Autopilot Reliability](docs/WAVE1_3_PRODUCTION_INTELLIGENCE.md) — timing coordination, multi-frame visual inspection, per-scene creative direction, final-video audio/visual integrity and the strengthened QA gate.


## Wave 1.4

- [Creative Execution & Production Refinement](docs/WAVE1_4_CREATIVE_EXECUTION.md) — cinematic execution fidelity, cross-engine transitions, vision-assisted QA, targeted Autopilot recovery, cost attribution, longer-form planning and the 3-minute documentary.

## Wave 1.5

- [Cinematic Scene Studio](docs/WAVE1_5_CINEMATIC_SCENE_STUDIO.md) — reference-image and text-to-scene Three.js cinematic scenes: reusable 3D worlds, validated camera presets/keyframes, volumetric clouds, god rays, film post-processing, live 3D preview, three render qualities, 16:9/9:16, versioned source, Skills Registry guidance and hand-off to the existing production/FFmpeg workflow.
- [Media cleanup](docs/MEDIA_CLEANUP.md) — delete old rendered videos, studio clips and generated preview/inspection frames from Renders → Storage cleanup (admin-only, bulk selection, per-item delete) to reclaim storage.
- [Video Tools & Guides](docs/VIDEO_TOOLS.md) — status + instructions for the video toolchain: Three.js, GSAP, PixiJS, Anime.js, FFmpeg and Playwright (installed + wired), Blender via MCP Connectors, and Remotion/Motion Canvas (evaluated, not integrated). In-app page: `/video-tools`.
