> **Wave 1 update:** `scene_production` stages can execute the browser scene engines (`huashu.motion`, `papercraft.scene`, `lineart.animation`, `hyperframes.render`); the render worker supports mixed scene-clip assembly. See [WAVE1_CAPABILITY_EXPANSION.md](WAVE1_CAPABILITY_EXPANSION.md).

# Production Intelligence Foundation (P0)

Generic, persisted, multi-stage production orchestration on top of Imagineer Labs' existing engines. Users give a topic, a creative brief and an approved channel profile; the AI Director plans the production; the orchestrator executes the plan in **AUTOPILOT** and leaves a finished package in **AWAITING REVIEW** (nothing is published automatically).

> This layer reuses the AI Director/API Hub (planning + usage ledger), Visual Asset Studio (images), Voice Engine (narration), Video Core + render worker (compositions and MP4), and the asset library/storage. It adds no new provider integrations and no microservices.

## Architecture

```
brief + approved channel profile
        │
        ▼
AI Director (LLM through API Hub) ── capability discovery ──▶ production plan + storyboard
        │
        ▼
production_runs / production_stages / production_events / production_assets  (Postgres, RLS)
        │
        ▼
ProductionOrchestrator (packages/production)
   dependency graph · conditional stages · retries · cancellation · run lock · stale recovery
        │  invokes
        ▼
CapabilityRegistry (apps/web/src/lib/production/capabilities.ts)
   brief.compile · script.compile · storyboard.compile · composition.assemble
   text.generate · image.generate · audio.narration · video.render · qa.verify
   delivery.package · asset.discover
   + registered UNAVAILABLE capabilities with reasons
        │  wraps
        ▼
existing engines: Visual Asset Studio, Voice Engine, Video Core, render queue/worker, assets library
```

### Packages and files

- **`packages/production`** (pure, tested):
  - `schema.ts` — Zod contracts: channel profile content, production brief, storyboard/scene/shot, stage plan/conditions/graph validation, usage, deliverables, run/stage records.
  - `capabilities.ts` — `CapabilityRegistry`, typed `Capability` interface (availability, execute, success/pending results, retryable error), provider selection helper.
  - `engine.ts` — `ProductionOrchestrator` + `ProductionStore` boundary: stage execution, dependency/conditional skipping, pending polling, retries, manual retry, stage regeneration, cancellation, run locking, stale-stage recovery, progress and `AWAITING REVIEW` finalization.
  - `cost.ts` — usage aggregation; costs only from known prices.
- **Web runtime** (`apps/web/src/lib/production/`):
  - `store.ts` — Supabase `ProductionStore` (RLS user session; atomic lock via compare-and-set).
  - `planner.ts` — AI Director: capability-aware structured planning + storyboard; normalizes timing; builds the stage DAG; records planning usage/cost on the plan.
  - `capabilities.ts` — wraps existing services as capabilities; registers unavailable capabilities honestly.
  - `service.ts` — `startProduction`, `advanceProductionRun`, `cancelProductionRun`, `retryProductionStage`, `regenerateProductionStage`, run detail (usage, cost, retries, signed MP4 link), run list.
  - `profiles.ts` — versioned channel profiles: drafts, edit draft, new version, one-way approval, active-profile resolution.
  - `assets.ts` — idempotent unified asset references (`production_assets`).
  - `pricing.ts`, `llm.ts` — API Hub pricing lookup and structured LLM completion with repair + token usage.
- **Database** — `supabase/migrations/20261220000000_production_orchestrator.sql`:
  - `channel_profiles` (versioned; approved rows immutable; edits create drafts)
  - `production_runs` (plan, storyboard, deliverables, lock, cancel flag)
  - `production_stages` (DAG edges, status, attempts, output, provider/model, usage, cost, timings; unique `(run_id, stage_key)`)
  - `production_events` (append-only structured history)
  - `production_assets` (cross-kind registry referencing existing storage/library assets with provenance)
  - RLS: viewer read; member create/update/approve/execute; admin delete. Events are append-only. Stages/events have composite FKs to the run's workspace to prevent cross-workspace injection.
- **UI**:
  - `/productions` — new production form (topic, brief, approved channel profile, platform/duration, optional stages) + recent runs.
  - `/productions/[runId]` — autopilot runner, stage timeline with Retry/Regenerate, cancel, plan/director notes, storyboard, deliverable package + signed MP4 link, usage/cost/retries, event history, asset registry, channel profile used.
  - `/channels` — versioned channel profiles, approve drafts, edit drafts, create new versions from approved versions.
  - `/channels/new`, `/channels/[profileId]/edit` — profile editor.
- **Demo** — `apps/web/scripts/production-demo.ts` (run against the configured Supabase + API Hub).

## Workflow model

- **Stages** (11 types): `creative_brief`, `research`, `script`, `storyboard`, `assets`, `scene_production`, `narration`, `editing`, `render`, `quality_check`, `delivery`.
- **Conditional**: required stages always run; optional stages are chosen by the AI Director and the brief. Optional stages whose capability is unavailable are **skipped with a recorded reason**. Stage conditions can depend on a capability and/or a brief flag. A stage whose dependency failed is skipped with `blockedBy`.
- **Dependencies**: validated DAG (`validateStageGraph`); only stages whose dependencies succeeded/skipped are runnable.
- **Statuses**: stage `pending → running → succeeded | waiting | failed | skipped | canceled`; run `planning → running → awaiting_review | failed | canceled`. `awaiting_review` is terminal and is the only delivery state.
- **Retries**: capability errors carry `retryable`; retryable failures go back to `pending` until `maxAttempts` (recorded per stage), non-retryable fail immediately. Long provider batches (`image.generate`, `audio.narration`) and the render queue return `pending`, persist partial output, and resume on the next `advance` call (idempotent via stage output).
- **Recovery / persistence**: state lives in Postgres; a new orchestrator instance resumes from it. A per-run lock (stored on the run, compare-and-set, TTL) prevents concurrent executors; stale locks can be stolen; `running` stages older than the stale threshold are recovered (`attempt < maxAttempts` → pending; else failed) and an event is written. Completed stages are never re-run by `advance`.
- **Manual override**: `retryStage` resets only a failed/canceled/skipped stage and its dependents; `regenerateStage` resets any stage and its dependents. Earlier stages keep their output, so the production does not restart. Cancellation sets a flag, cancels open stages, and best-effort cancels a queued render job.
- **Cost/observability**: per-stage `provider`, `model`, `usage[]`, `costUsd` (nullable), duration, attempt; structured events; run-level usage summary, total known cost, retries and stage time. Token cost uses the same `api_model_pricing` rules as the API Hub ledger. Images have no per-image price in the model and are stored as unpriced (`costUsd: null`); characters are priced only when a pricing row exists. Nothing is fabricated; API Hub continues to record raw provider usage.

## Capability matrix (today)

| Capability                                                                                                       | Kind                 | Status                               | Backed by                                                                                                |
| ---------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `text.generate`                                                                                                  | text                 | available                            | API Hub chat model + `apiHubLLM` (planning uses the same LLM chain, structured + repaired)               |
| `image.generate`                                                                                                 | image                | available (live image model)         | Visual Asset Studio: `proposeCustom` → `generateCandidates` → `reviewCandidate` → `insertImageIntoScene` |
| `audio.narration`                                                                                                | audio                | available (healthy voice connection) | Voice Engine: `createSegment` → `generateSegment` → `placeSegmentOnTimeline`                             |
| `video.render`                                                                                                   | render               | available                            | render queue (`requestRender`) + `services/render-worker` (resvg → ffmpeg → MP4 in `renders`)            |
| `brief.compile`, `script.compile`, `storyboard.compile`, `composition.assemble`, `qa.verify`, `delivery.package` | text/render/analysis | available (local deterministic)      | Video Core composition model, storyboard validation, deterministic QA, delivery packaging                |
| `asset.discover`                                                                                                 | discovery            | available                            | `assets` library                                                                                         |
| `research.web`                                                                                                   | discovery            | **unavailable**                      | no web research/search provider connected                                                                |
| `video.generate`                                                                                                 | video                | **unavailable**                      | no AI video provider connected                                                                           |
| `animation.generate`                                                                                             | animation            | **unavailable**                      | no animation engine; motion comes from Video Core presets/keyframes                                      |
| `character.animate`                                                                                              | animation            | **unavailable**                      | no rigging/character animation engine                                                                    |
| `render.browser`                                                                                                 | render               | **unavailable**                      | browser-renderer worker not deployed/running                                                             |
| `visual.analyze`                                                                                                 | analysis             | **unavailable**                      | Video Analyzer is a separate tool; inline analysis not wired in                                          |
| `audio.music`                                                                                                    | music                | **unavailable**                      | no music-generation provider                                                                             |

Extension points: implement `Capability` (descriptor, availability, execute) in `capabilities.ts` and register it in `buildProductionRegistry`; add its id to the planner's catalog automatically (discovery reads the registry). Connector/MCP tool invocation, Blender/3D, browser rendering and web research can be added as new capabilities without touching the orchestrator.

## Running

Apply the migration (hosted DB was migrated directly for this P0):

```bash
supabase db push   # or psql -f supabase/migrations/20261220000000_production_orchestrator.sql
```

The web UI uses the normal signed-in session. Long provider work runs inside server actions (route segment `maxDuration = 60`); the browser autopilot runner advances one bounded batch at a time.

Demo (uses real providers; needs the render worker running and network access):

```bash
cd apps/web
set -a; . ../../.secrets/supabase.env; . ../../.secrets/app.env; set +a
NODE_OPTIONS="--conditions=react-server" pnpm exec tsx scripts/production-demo.ts
# If local DNS is unavailable, run with the DoH proxy:
# NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:8899 pnpm exec tsx scripts/production-demo.ts
```

The script signs in with a workspace member account (RLS enforced; it tries `DEMO_EMAIL`/`DEMO_PASSWORD` if set, then `.secrets/owner-login.txt`, then `.secrets/guest-login.txt`), creates and approves an **AI Explained** channel profile, starts the "How artificial intelligence works" 60-second production, advances it until terminal, and prints/saves the report (stages, skipped reasons, usage, cost, deliverables, render job). The render worker (`services/render-worker`) must be running with `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`; the demo's images/voice call the API Hub providers directly.

## Demo result (real run, 2026-12-14)

Brief: **"Create a 60-second educational video explaining how artificial intelligence works."** Channel profile: _AI Explained v1_ (created + approved through the versioned flow). Director model: `gpt-4.1-mini` (AI Director plan + storyboard, 5 scenes, 60s planned).

| Stage            | Capability           | Result                                                                                                                                           |
| ---------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| creative_brief   | brief.compile        | succeeded                                                                                                                                        |
| script           | script.compile       | succeeded                                                                                                                                        |
| storyboard       | storyboard.compile   | succeeded                                                                                                                                        |
| scene_production | video.generate       | **skipped** — "No AI video-generation provider is connected…"                                                                                    |
| editing          | composition.assemble | succeeded (1920×1080 @ 30fps, 5 scenes, headline/kicker layers, transitions)                                                                     |
| assets           | image.generate       | succeeded — 5 images via OpenAI `gpt-image-2` (Visual Asset Studio → approved → placed in scenes)                                                |
| narration        | audio.narration      | succeeded — 5 takes via ElevenLabs `eleven_multilingual_v2`, voice "Anika - Sweet and Lively", 630 characters, placed on timeline with subtitles |
| render           | video.render         | succeeded — render job `6d54d74d-5197-4c3a-b056-f4d921762fd6`                                                                                    |
| quality_check    | qa.verify            | succeeded (storyboard, composition validity, MP4 output, 5/5 images, 5/5 narration, duration)                                                    |
| delivery         | delivery.package     | succeeded — video + storyboard + script + 5 images + narration deliverables; run state **awaiting_review**                                       |

- Run: `48396d16-5734-4579-87d1-ffc16af5744c` (production "How Artificial Intelligence Works: A Clear Analogy"). Terminal state **AWAITING REVIEW**; nothing was published.
- Output MP4: `renders/687e1f2e-6a72-4758-ab2d-bc9ad07de2d4/6d54d74d-5197-4c3a-b056-f4d921762fd6.mp4` — verified 4.6 MB, 58.0s (scene durations fitted to narration), H.264 1920×1080 30fps, AAC stereo audio, mov_text subtitles (plus burned-in captions), 6 registry assets (5 images + 1 video).
- Usage recorded: 11 usage records across OpenAI and ElevenLabs (planning 1,292 in / 937 out tokens; 5 images; 630 characters). **Estimated cost: unpriced** — no `api_model_pricing` rows matched `gpt-4.1-mini`, `gpt-image-2` or the ElevenLabs model, so `costUsd` stays `null` and the UI shows "Unpriced"; raw usage is still in the API Hub ledger. No costs were invented.
- A first attempt (`3b40ebb8-b84c-458a-9102-d4ea567c81b9`) failed at the assets stage with a persisted error ("The composition has not been assembled yet.") because the initial stage graph generated images before the composition existed. The stage order/dependencies were corrected (editing before assets/narration), and the retry-new-run succeeded; the failed run remains in the history with its stage error.
- UI smoke test (Next server, signed-in member): `/channels` (AI Explained v1 Active/Approved), `/productions` and `/productions/[runId]` render with 200; the detail page shows Awaiting review, Download MP4, plan, stages, storyboard, event history and asset registry. Unauthenticated `/productions` redirects to `/login?next=/productions`.

## Tests

`packages/production` (Vitest, 24 tests across 3 files) covers:

- dependency execution order and `AWAITING REVIEW` finalization with deliverables;
- conditional/unavailable stage skipping (optional + capability conditions);
- required-stage unavailability → failure → manual retry after recovery;
- retryable failures up to `maxAttempts`, non-retryable failures, manual retry;
- pending work + polling with persisted output, resume with a brand-new orchestrator (no repeated completed stages);
- cancellation before execution and during execution;
- stale-running-stage recovery, stale run-lock takeover, fresh-lock exclusion;
- dependency-failed skipping (`blockedBy`);
- stage regeneration resets only the target and dependents (earlier outputs preserved);
- progress computation and DAG validation (duplicate/unknown/self/cycle);
- capability registry: registration, duplicate/invalid id rejection, discovery with availability/providers, unknown/unavailable/invalid errors, retryable wrapping, provider selection;
- cost helpers: only known prices counted; unpriced records never invented.

```bash
pnpm --filter @imagineer/production test
pnpm --filter @imagineer/production typecheck
pnpm --filter @imagineer/production lint
```

Web: `pnpm --filter @imagineer/web lint|typecheck|test|build` (186 existing tests plus production pages/actions).

## Known gaps / next milestone

1. **Background executor**: the workflow is persisted and resumable, but advancing is driven by the open UI (autopilot runner), matching Quick Reel's pattern. For unattended 24/7 production, run the orchestrator in a worker loop (render-worker or a dedicated production worker with service role/user context). Everything needed (stage graph, locks, recovery, idempotency) is already in place.
2. **Capability breadth**: no video-generation/3D/animation/research/music providers yet; the browser-renderer worker needs deployment. These are registered as unavailable so the Director does not plan around them; add capability adapters as engines arrive.
3. **Images/characters cost**: image pricing is not modelled (unpriced records); narration cost is priced only when `api_model_pricing` has a row for the ElevenLabs model.
4. **Connector/MCP tools** are not yet exposed as capabilities (asset discovery covers the library); `connector.invoke` is a natural next capability.
5. **Database types** for the five new tables were hand-added to `apps/web/src/lib/supabase/database.types.ts` (the Supabase CLI could not run here); regenerate with `pnpm db:types` when the local Supabase stack is available.
6. **Preview UI**: the review page links to the signed MP4 and shows storyboard/script/events; a richer review/approval workflow (comments, per-scene regeneration requests, publish hand-off) is future work. Delivery deliberately stops at AWAITING REVIEW.
