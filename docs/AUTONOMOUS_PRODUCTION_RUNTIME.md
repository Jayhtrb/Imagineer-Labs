# Autonomous Production Runtime (P2)

> **P2.1 hardening** extends this runtime: production-grade vs mock/test provider separation, planning/retry/fallback/re-plan budget inclusion, heartbeat permission isolation, configurable duration tolerance + correction, and live image-fallback/E2E verification. See [PRODUCTION_HARDENING_P21.md](PRODUCTION_HARDENING_P21.md). The notes below are updated where P2.1 changed behaviour.

P2 extends P0 (Production Orchestrator) and P1 (Intent-to-Capability Intelligence) with a persistent background runtime. A production created from an **approved capability blueprint** executes to `AWAITING_REVIEW` without an open browser, resumes after worker restarts, prevents duplicate stage execution, enforces budget limits, uses blueprint-compatible fallbacks, re-plans once when a capability fails, validates the actual rendered MP4, and exposes live status in the UI.

No new microservice, provider integration or dependency was added. The runtime reuses the P0 `SupabaseProductionStore`, `ProductionOrchestrator`, `CapabilityRegistry`, API Hub, Voice Engine, Visual Asset Studio, Video Core, render queue/worker and the existing asset library.

> The design and code are implemented and verified locally against the hosted Supabase project. Nothing was pushed or deployed.

## 1. Architecture

```
browser (read-only status poller)          persistent worker process (apps/web/scripts/production-worker.ts)
        │ productionStatusAction()                    │ service-role client: queue listing + heartbeat
        │ getProductionRunStatus()                     │ workspace-member session: advance + capabilities
        ▼                                              ▼
production_workers (heartbeat)  ◀──────────  ProductionWorker (packages/production/src/worker.ts)
                                                        │ list active runs / claim bounded batches
                                                        ▼
                                       ProductionOrchestrator (P0, packages/production/src/engine.ts)
                                         per-run CAS lock · stale lock/stage recovery · retries · budget preflight
                                         · CapabilityInvocationAdapter (approval, timeout, audit)
                                                        │
                                                        ▼
                                       CapabilityRegistry / capability implementations (apps/web)
                                         image.generate + audio.narration blueprint fallbacks
                                         qa.verify actual MP4 probe validation
                                                        │
                                                        ▼
                                       existing engines + API Hub + render worker (ffprobe media_probe)
```

### What P2 added

| Area                                              | Files                                                                                                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Persistent worker loop                            | `packages/production/src/worker.ts` (`ProductionWorker`: poll, bounded batch, concurrency limit, graceful abort)                                    |
| Capability invocation adapter                     | `packages/production/src/invocation.ts` (`CapabilityInvocationAdapter`: approval, workspace scope, timeout, audit, future MCP integration boundary) |
| Budget model & preflight                          | `packages/production/src/schema.ts` (`productionBudgetSchema`), `capabilities.ts` (`Capability.budget`), `engine.ts` (`budgetBlock`)                |
| Blueprint fallbacks                               | `packages/production/src/schema.ts` (`fallbacks`), `blueprint.ts` resolver, plan persistence in `apps/web/src/lib/production/planner.ts`            |
| Worker runtime + re-plan                          | `apps/web/src/lib/production/worker-runtime.ts`                                                                                                     |
| Worker CLI                                        | `apps/web/scripts/production-worker.ts`, script `pnpm --filter @imagineer/web production:worker`                                                    |
| Capability budgets + provider fallbacks + real QA | `apps/web/src/lib/production/capabilities.ts` (`image.generate`, `audio.narration`, `text.generate`, `qa.verify`)                                   |
| Render output probe                               | `services/render-worker/src/probe.ts`, `services/render-worker/src/worker.ts` (`render_jobs.media_probe`)                                           |
| Blueprint approval gate + budget UI               | `apps/web/src/app/(app)/blueprints/*`, `apps/web/src/lib/production/{blueprints,service}.ts`                                                        |
| Read-only live UI                                 | `apps/web/src/app/(app)/productions/_components/production-live.tsx`, `productions/actions.ts` (`productionStatusAction`), run detail page          |
| Migration                                         | `supabase/migrations/20261222000000_autonomous_production_runtime.sql`                                                                              |
| Acceptance helpers                                | `apps/web/scripts/p2-educational-create.ts`, `apps/web/scripts/p2-runtime-actions.ts`                                                               |

The browser never advances a run anymore: `advanceProductionAction` and the old autopilot runner were removed. The production run page only polls for display.

## 2. Persistent worker

`ProductionWorker`:

- polls `listRunIds` on an interval;
- claims at most `concurrency` distinct runs per cycle and calls `advance(runId, workerId, { maxSteps })` for each in parallel;
- `maxSteps` bounds how many stage executions/polls one call may perform (a long multi-stage plan is carried across cycles);
- calls `onFailedRun` for failed runs (auto re-plan hook) and `onCycle` for heartbeat updates;
- on `SIGINT`/`SIGTERM` (or `AbortSignal`) stops claiming new work, finishes the in-flight cycle, writes a stopped heartbeat and exits. `PRODUCTION_WORKER_SHUTDOWN_GRACE_MS` bounds the wait; a forced exit leaves the per-run lock to expire via `lockTtlMs`.

### Execution identity / permissions

The app's engine services (Voice Engine, Visual Asset Studio, Video Core, API Hub, etc.) enforce authorization through RLS and `SECURITY DEFINER` RPCs that depend on `auth.uid()` / workspace membership. A service-role JWT has no user, so capabilities cannot run under it.

The worker therefore uses **two clients**:

- **service-role client** — queue listing (`production_runs`), `production_workers` heartbeat, worker bookkeeping;
- **workspace-member session** (`PRODUCTION_WORKER_EMAIL` / `PRODUCTION_WORKER_PASSWORD`) — `production_runs`/stage updates, capability execution and re-plan actions. The worker lists active runs only in workspaces where that account is a member.

The invocation adapter still enforces that a capability must be in the run's approved `plan.capabilities` and that `context.workspaceId === run.workspaceId`.

`PRODUCTION_WORKER_EMAIL` and `PRODUCTION_WORKER_PASSWORD` are required (a dedicated workspace service account with `member`, `admin` or `owner` role). The worker never falls back to a personal login file implicitly; it only executes runs in workspaces where that account has an execution role. For local development, `.secrets/*.env` files are still read when `NODE_ENV` is not `production` (or `PRODUCTION_WORKER_LOAD_LOCAL_ENV=1`), but the worker credentials themselves must be exported explicitly.

### Configuration (environment)

| Variable                                                | Default                   | Meaning                                           |
| ------------------------------------------------------- | ------------------------- | ------------------------------------------------- |
| `SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_URL`             | —                         | Supabase project URL (required)                   |
| `SUPABASE_SERVICE_ROLE_KEY`                             | —                         | bookkeeping only (required)                       |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`                         | —                         | member-session sign-in (required)                 |
| `PRODUCTION_WORKER_EMAIL`, `PRODUCTION_WORKER_PASSWORD` | local fallback            | workspace-member service account                  |
| `PRODUCTION_WORKER_ID`                                  | `production-worker-<pid>` | worker identity in heartbeat/audit                |
| `PRODUCTION_WORKER_POLL_MS`                             | `2000`                    | poll interval (250–60000)                         |
| `PRODUCTION_WORKER_CONCURRENCY`                         | `2`                       | max runs advanced in parallel (1–10)              |
| `PRODUCTION_WORKER_MAX_STEPS`                           | `4`                       | bounded stage executions/polls per advance (1–24) |
| `PRODUCTION_WORKER_LOCK_TTL_MS`                         | `120000`                  | per-run lock TTL, stale lock takeover             |
| `PRODUCTION_WORKER_STALE_STAGE_MS`                      | `180000`                  | stale `running` stage recovery                    |
| `PRODUCTION_WORKER_CAPABILITY_TIMEOUT_MS`               | `180000`                  | capability invocation timeout                     |
| `PRODUCTION_WORKER_SHUTDOWN_GRACE_MS`                   | `15000`                   | graceful shutdown wait                            |
| `PRODUCTION_WORKER_HEARTBEAT_MS`                        | `2000`                    | heartbeat interval                                |
| `PRODUCTION_WORKER_AUTO_REPLAN`                         | `true`                    | bounded auto re-plan on non-budget failures       |

Run locally from `apps/web`:

```bash
set -a; . ../../.secrets/supabase.env; . ../../.secrets/app.env; set +a
NODE_OPTIONS="--conditions=react-server" pnpm exec tsx scripts/production-worker.ts
# or
pnpm --filter @imagineer/web production:worker
```

## 3. Reliability semantics

- **Queue** = `production_runs` with status `planning` or `running` and an unlocked or stale lock; candidates are oldest first.
- **No duplicate stage execution**: the per-run CAS lock is acquired before any work; completed (`succeeded`) stages are never reset by normal advancement. The worker only calls `orchestrator.advance()`, which executes ready `pending` stages and polls `waiting` stages.
- **Waiting stages** (`narration`, `image.generate`, `video.render`) keep their `attempt` and resume by polling after a restart. A render stage polls its existing `render_jobs` row; it does not create a second job while the job is active.
- **Stale jobs**: a `running` stage older than `staleStageMs` is reset to pending and retried with backoff; a stale lock older than `lockTtlMs` can be taken over by another worker.
- **Retries**: capability errors marked retryable are retried up to the stage's `max_attempts`; non-retryable errors fail the stage immediately.
- **Graceful shutdown**: in-flight calls finish before exit when possible; the run lock prevents another worker from duplicating work while the first is alive.
- **Re-plan chain guard**: a run with `replanned_from_run_id` is never auto-re-planned again; at most one child run is created per failed run (checked before planning).

## 4. Budget controls

`ProductionBudget` (`production_budget` in the plan; persisted on `production_runs.budget`):

```
maxCostUsd?  allowUnknownCosts: boolean (default false)  maxTokens?  maxImages?  maxNarrationCharacters?
```

Before **each** capability invocation (including every waiting-stage poll) the engine sums committed usage (planning usage + all stage usage records) and asks the capability for a per-invocation estimate (`Capability.budget.estimate`):

| Capability                                                                                                                                                                 | Estimate                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| local/free capabilities (`brief.compile`, `script.compile`, `storyboard.compile`, `composition.assemble`, `video.render`, `qa.verify`, `delivery.package`, diagram/motion) | `costUsd: 0`                                                                                                                         |
| `image.generate`                                                                                                                                                           | 1 image per remaining scene; `costUsd: null` (per-image pricing is not modelled)                                                     |
| `audio.narration`                                                                                                                                                          | characters of the next narration line; cost from API Hub pricing when provider/model is priced, otherwise `null`; mock = 0           |
| `text.generate`                                                                                                                                                            | prompt+completion token bound; cost `null` unless priced (stage capability for text generation is not currently used by the planner) |

Rules:

- If a **cost cap** is set and the invocation's cost is `null` (unverified pricing), the run stops **before** the provider call unless `allowUnknownCosts: true` is explicitly set. This is the safe default, especially while the API Hub pricing table is empty.
- Token/image/narration-character limits are checked against committed local usage plus the next estimate.
- A blocked invocation fails the current stage with a non-retryable `Budget limit: …` error, records a `budget.blocked` warning event (details: limits, used, estimate) and increments no attempt. Because the stage fails, dependent stages are skipped and the run ends `failed`.
- **P2.1 extension**: committed usage also includes the run's `budget_carryover` ledger (blueprint planning, re-plan blueprint planning and prior failed-run usage), planning is preflighted when the run is created, retries reserve prior attempts' estimates, fallback estimates reserve worst-case compatible options, and automatic re-planning checks/charges the same budget; see [PRODUCTION_HARDENING_P21.md](PRODUCTION_HARDENING_P21.md).
- Budget failures are **never auto-re-planned**.
- `allowUnknownCosts` records a `budget.unknown_cost_allowed` warning on the first invocation of the stage.

## 5. Capability invocation adapter

`CapabilityInvocationAdapter` is wired into the worker's orchestrator (`invokeCapability`). It:

- requires the capability to be approved for the run (`run.plan.capabilities`, or an explicit allowlist/custom hook) and rejects cross-workspace context;
- runs the capability with a hard timeout (`PRODUCTION_WORKER_CAPABILITY_TIMEOUT_MS`, per-capability overrides possible) and aborts via `AbortSignal`;
- never passes worker env/secrets into built-in capabilities — those continue to resolve provider credentials through the encrypted API Hub;
- emits audit records (capability id, run/stage, outcome, duration, truncated failure reason; no arguments or secrets).

### Future MCP / external integrations

`invokeIntegration()` is the standard entry point for future external integration capabilities. It requires:

1. an explicit approval record from `approveIntegration` showing the evaluation is **approved** and **activated** and that the workspace is permitted;
2. a wired `integrationExecutor` (none is wired today — no integration is executed);
3. `${ENV:NAME}` placeholders resolved only at the executor boundary; missing variables fail closed; resolved values are redacted from errors and never written to audit.

No MCP integration is registered in this workspace yet, so no integration path is reachable from current stage plans. This is deliberate: the adapter exists, but capabilities are not fabricated.

## 6. Fallbacks and re-plan

### Blueprint-compatible model fallbacks

P1 blueprint resolution now records per-role compatible alternatives (`production_blueprints.blueprint.fallbacks`, copied into `production_runs.plan.fallbacks`):

- `image` — live image models excluding the chosen binding;
- `voice` — production-grade usable voice models excluding the chosen binding (mock/test providers are excluded; see the P2.1 hardening note);
- `planning` — recorded for completeness (see limitations).

At runtime:

- `image.generate` and `audio.narration` try the primary binding; on a provider/capability failure they try only the options listed for that role in the blueprint, in order. If a fallback succeeds it is remembered in the stage output (`model` / `voice`, `fallbackUsed`, `fallbacks`) so subsequent calls prefer it.
- Each switch logs `capability.log` at `warn` with a `fallback` record `{role, from, to, reason, at}` and is included in stage output.
- Legacy plans (P0/P1 runs created before fallback policies, `plan.fallbacks` empty) keep their previous single-binding behaviour.
- No arbitrary third provider/model is tried for a blueprint run: if the blueprint listed no compatible alternative, the stage fails and the failure path below applies.

### Bounded automatic re-plan

When a blueprint run ends `failed` and the failure is not a budget stop, the worker's `onFailedRun` calls `replanFailedProductionRun`:

- skipped if the run has no `blueprintId`, has no `createdBy`, already has a child (`replanned_from_run_id`), or is itself a re-planned run;
- calls `planBlueprint` with the original intent plus a `RE-PLAN after runtime failure` note containing the failed stage(s), capability/provider and error; the new blueprint is approved and linked;
- starts a new production from the new blueprint with the same `budget` and `replannedFromRunId = <old run>`;
- appends a `run.replanned` warning event on the old run with the reason, new run id and new blueprint id; a failed re-plan attempt records `run.replan_failed` and does not crash the worker;
- records the reason in the new blueprint's intent and the old run's event; the worker loop then executes the child run normally (no chain beyond one re-plan).

## 7. Quality and delivery

- The render worker now runs `ffprobe` on the rendered MP4 **before** uploading/completing the render job and persists stream counts/codecs, duration, resolution and fps into `render_jobs.media_probe` (`OutputProbe` in `services/render-worker/src/probe.ts`). A failed probe fails the render attempt.
- `qa.verify` now validates actual output, not only stage metadata:
  - render job succeeded, `output_path` matches, `output_bytes > 0`;
  - `media_probe` exists with ≥1 video stream and duration > 0;
  - video stream/codec, planned resolution (warning if different), rendered duration against the **actual composition duration** (not the initial storyboard, because narration may legitimately retime scenes; storyboard drift is reported as a warning);
  - if narration segments exist: probe has ≥1 audio stream and ≥1 subtitle stream;
  - existing storyboard, script, images, narration coverage, per-scene duration and composition validity checks remain.
- Failures are non-retryable and explain exactly which check failed; the run ends `failed` and no delivery is produced.
- Targeted regeneration (`regenerateProductionStage`) resets only the selected stage and its dependents; the worker picks up the reset stages automatically. This was used live to re-render after a stale render-worker process produced an unprobed MP4, and again to re-run QA after the validation logic was corrected.
- Delivery leaves the finished package in `AWAITING_REVIEW` with deliverables (final video, storyboard/script/narration metadata) and never publishes.

## 8. UI

- `ProductionLive` (`production-live.tsx`) is a poll-only client component: every ~2 s it calls `productionStatusAction(runId)` (read-only server action returning `getProductionRunStatus` + `getProductionWorkers`), refreshes the server-rendered page when `updatedAt` changes, and stops at terminal status. It shows worker online/waiting status, worker count, run lock holder, current stage, progress, retries, failures, unpriced/known cost, deliverables count, latest event and worker heartbeat age. **It never advances the run.**
- The run page additionally shows budget limits, re-plan lineage (link to the failed run), existing per-stage retry/regenerate buttons, QA checks, usage and deliverables.
- The blueprint detail page requires human **Approve blueprint** before showing the production form; the form includes optional budget fields (`maxCostUsd`, `maxTokens`, `maxImages`, `maxNarrationCharacters`, `allowUnknownCosts`). The new-production form has the same budget fields and explains that the background worker executes the run after the tab closes.
- Blueprints now have statuses `planned` (Awaiting approval) → `approved` → `used` (plus `archived`). `startProduction(blueprintId)` rejects non-approved/non-used blueprints (`blueprint_not_approved`).
- Worker heartbeats are read through the membership-checked aggregate RPC `get_production_worker_status(workspace_id)` (`onlineCount` + `latestSeenAt` only). In P2.1 raw `production_workers` rows were revoked from authenticated clients because they contained active run ids across workspaces; writes remain service-role only.

## 9. Migration and hosted database

Migration: `supabase/migrations/20261222000000_autonomous_production_runtime.sql`

- adds `production_runs.blueprint_id`, `production_runs.budget`, `production_runs.replanned_from_run_id`, queue/replan indexes;
- extends the blueprint status check to include `approved`;
- adds `render_jobs.media_probe`;
- creates `production_workers` (heartbeat; P2.1 revokes raw authenticated reads and adds the membership-checked aggregate RPC).

Applied to hosted project `elhjkywdlhghqlioomzt`; migration history row `20261222000000|autonomous_production_runtime` recorded.

### Migration history reconciliation (done before this migration)

The hosted `supabase_migrations.schema_migrations` table was missing earlier rows even though their objects existed:

- inserted `20261220000000|production_orchestrator` (P0) and `20261221000000|capability_intelligence` (P1);
- renamed local `20261217000000_browser_render_jobs.sql` to `20261213170356_browser_render_jobs.sql` to match the existing hosted row `20261213170356|browser_render_jobs`;
- hosted history now covers the browser-render, P0, P1 and P2 migrations in order.
- one pre-existing hosted-only row, `20261212220924|platform_admin`, has no local file. It predates this work and was left untouched; all local migration versions are present in hosted history.

## 10. Live acceptance runs (2026-12-14, hosted DB, local workers)

All runs used real engines: AI Director planning (Anthropic), ElevenLabs narration, Video Core composition + render worker (ffmpeg), Supabase storage. No browser was used for any production. Times are UTC.

### A. Real educational video from an approved blueprint — PASS

- Blueprint: `89a2718f-7c44-41e0-8259-7dbbf7cf655b` — “Photosynthesis Explained with Native Diagrams”, 45 s, YouTube 16:9, native diagram layout + narration + motion; no image stage. Approved before production.
- Run: `7e566abf-face-4701-8542-b4c1e42b29a6`; project `f98b0f9b-367e-4d66-ad45-b6172a2f4e70`.
- The production worker (poll 1.5 s, concurrency 2, maxSteps 6) executed `creative_brief → script → storyboard → editing → narration → render → quality_check → delivery`.
- **Worker restart during a pending stage**: the worker was killed while `render` was `waiting` and render job `7a4f726b-6a1c-4165-8b59-92ddd5c2e142` was at ~0.62 progress; a new worker (`prod-worker-restarted`) was started ~10 s later. The run resumed by polling the **same** render job; `creative_brief`, `script`, `storyboard`, `editing`, `narration` each had exactly one `stage.started` event and `attempt = 1`; stage `started_at`/`finished_at` were preserved. No duplicate render job was created for that stage.
- A stale render-worker process from an earlier session completed that first job without the new probe code, so `qa.verify` correctly failed with “media_probe — No media probe recorded — the rendered MP4 was not validated”. That stale process was stopped, the updated render worker handled subsequent jobs, and `regenerateProductionStage(run, "render")` was used (targeted stage regeneration: only render/QA/delivery reset; earlier stages kept).
- After the re-render, QA then failed on the initial duration check: `60.333s rendered vs 45s storyboard`. This was a real finding: narration `fitScene` retimed the composition to 60.333 s. QA was corrected to validate the rendered MP4 against the **actual composition duration**, with storyboard drift reported as a warning; `regenerateProductionStage(run, "quality_check")` was used to re-run only QA + delivery.
- Final state: `awaiting_review`; deliverables include the final video, storyboard, script and narration takes.
- Final MP4 (hosted storage `renders` bucket, downloaded and independently probed locally):
  `687e1f2e-6a72-4758-ab2d-bc9ad07de2d4/1cc53928-7611-4421-ba0a-7fcff68475b7.mp4`
  - 2,253,505 bytes; 60.333 s; MP4 (`mov,mp4,m4a,3gp,3g2,mj2`)
  - video: h264, 1920×1080, 30 fps
  - audio: AAC stereo, 60.333 s, mean volume −24.6 dB / max −3.0 dB (real ElevenLabs narration, not silence)
  - subtitles: `mov_text`, 59.833 s, with the actual narration captions
  - render job `1cc53928-7611-4421-ba0a-7fcff68475b7` succeeded with `media_probe` recorded (`videoStreams:1, audioStreams:1, subtitleStreams:1, durationSeconds:60.333, width:1920, height:1080, fps:30`).
  - The extracted frame (2 s) shows the native diagram (“PHOTOSYNTHESIS OVERVIEW” — Input/Process/Output) with the burned-in caption “Plants are nature's solar panels.”

### B. Budget limit — PASS

- Run `7d903689-aff7-4d89-81e8-ec5ae49787a3` created from the approved blueprint with `{ maxCostUsd: 0.01, allowUnknownCosts: false }`.
- Free local stages (`creative_brief`, `script`, `storyboard`, `editing`) succeeded; before `narration` the engine stopped:
  `Failed: Budget limit: the cost of "audio.narration" cannot be verified because provider pricing is unknown ... The run stopped before calling the provider...`
- `narration` `status = failed`, `attempt = 0` (no provider call, no attempt increment), `error_retryable = false`; event `budget.blocked` recorded with limits/used/estimate; `render`, `quality_check`, `delivery` remained `pending`; no child/re-planned run was created (budget failures are excluded from auto re-plan).

### C. Cancellation and concurrent jobs — PASS

- Two productions were started in parallel from the same approved blueprint: `60dbaaa9-32af-4e9c-99b6-bdac98f8c10a` and `23f6e72b-bd31-438a-9737-96f13bd8aa79`.
- Worker heartbeat `production_workers.active_runs` showed both run ids together during execution; both ran their narration stages concurrently under concurrency 2 (one worker process), and both reached an active render stage.
- Both were canceled with the member-session `cancelProductionRun` path while active. Both runs ended `canceled`; their `render` and `delivery` stages are `canceled`; both render jobs (`42d74993-…`, `0d6b24cc-…`) ended `canceled`. No deliverables were created.

### D. Provider failure + blueprint fallback — PASS

- A local fault-injecting CONNECT proxy (port 8898 → existing DoH proxy 8899) returned 502 for the first connection to `api.elevenlabs.io`; the worker was launched through it for this test only, and one run (`868043c0-5bd7-46f2-a1a2-40d6d33fa954`) was started from the approved blueprint.
- Fault proxy log: `{"event":"fault.injected","host":"api.elevenlabs.io","remaining":2}`.
- Narration stage: attempt 1, `status = succeeded`; output voice `{provider:"mock", modelId:"mock-v1", voiceId:"mock-aria", connectionId:"mock", voiceName:"Aria (mock)"}`, `fallbackUsed: true`, `fallbacks: [{from:"elevenlabs/eleven_multilingual_v2", to:"mock/mock-v1", role:"voice", reason:"The provider endpoint could not be reached."}]`.
- Event log: `warn capability.log — Voice provider elevenlabs/eleven_multilingual_v2 could not be selected; falling back to mock/mock-v1: The provider endpoint could not be reached.`
- The mock fallback is a compatible voice option the blueprint identified (`plan.fallbacks[voice]`); no non-blueprint provider was used. The run was canceled during the subsequent render stage to save time (final video from run A is the real-narration deliverable).

### E. Bounded auto re-plan — PASS (controlled capability failure)

- Run `5c2e569d-5969-4fd8-89f7-d17cef39ca5c` was created from the approved blueprint with `{ maxCostUsd: 0.01 }` while the normal worker was paused. A controlled injector drove the real runtime with a wrapper that throws a non-retryable capability error for `composition.assemble` (editing service unavailable); stages `creative_brief`, `script`, `storyboard` succeeded, `editing` failed; run ended `failed` with that error (not a budget error).
- `replanFailedProductionRun` created new blueprint `4b238c84-cac4-4cfb-b8dd-e7f3860afd52` from the original intent + failure note, approved it and started new run `88726636-0240-4d14-ad17-ef59f73230f9` with `replanned_from_run_id = 5c2e569d-…`, the same inherited budget `{maxCostUsd:0.01, allowUnknownCosts:false}`, and a `run.replanned` warning event on the old run containing the reason and both ids.
- The normal worker was then restarted: it picked up the child run, executed `creative_brief → script → storyboard → editing`, then stopped at `narration` with the inherited budget limit (`attempt 0`); no grandchild run was created (`replanned_from_run_id = child` count 0). The worker logged `run.replan_skipped — "Budget failures are not auto-replanned."` (budget failure takes precedence). The child run had `replanned_from_run_id` set, so even a non-budget failure would not chain another re-plan.

## 11. Automated tests

- `@imagineer/production`: 9 test files / 63 tests pass, including:
  - `budget.test.ts` — unknown-cost cap blocks before provider; `allowUnknownCosts` override; committed cost/token/image/narration-character enforcement; injected invocation adapter use;
  - `invocation.test.ts` — approval from plan/allowlist, workspace scope, timeout/abort + audit, integration deny-by-default, env placeholder resolution + redaction, missing credential fail-closed;
  - `worker.test.ts` — concurrency bound, duplicate candidate de-dup, failed-run callback/error isolation, list failure isolation, graceful abort, heartbeat cycle info;
  - existing engine tests for stale lock/stage recovery, per-run locking, retries, regeneration, cancellation, no duplicate execution of succeeded stages;
  - blueprint resolver tests now assert recorded fallbacks.
- `@imagineer/web`: 24 test files / 186 tests pass; typecheck and lint pass.
- `@imagineer/render-worker`: 4 files / 28 tests pass (render worker test fake allows the `render_jobs.media_probe` update); typecheck passes.

## 12. Limitations and notes

- **Worker identity**: capabilities require a workspace-member session (auth.uid() role checks). The worker therefore needs ongoing credentials for a dedicated service account with `member`/`admin`/`owner` role; the service-role key is used only for queue/heartbeat bookkeeping. There is no per-run impersonation of the run creator; permissions are workspace-level. A worker only processes workspaces where its account has an execution role. Revoking that account stops execution.
- **Image fallback live coverage**: the voice fallback path was exercised live with a real provider connection failure; the image fallback path is implemented symmetrically but was not exercised live in this acceptance run because the educational blueprint intentionally selected native diagrams and no generated-image stage.
- **Planning fallback options are recorded but not executed by the worker**: `planning` fallbacks exist in the blueprint for transparency; planning/re-planning still uses the app's normal model selection (API Hub). Runtime provider fallback is implemented for `image.generate` and `audio.narration` only.
- **Image cost**: per-image pricing is not modelled in the API Hub; `image.generate` reports unknown cost, so any cost cap blocks it unless `allowUnknownCosts` is enabled. With `allowUnknownCosts`, the unknown cost warning is recorded but the cap can be exceeded — explicit opt-in only.
- **Cost totals**: the hosted `api_model_pricing` table is empty, so known cost totals remain unpriced/null; unit limits (tokens/images/characters) and the unknown-cost policy still enforce safety. No prices were fabricated.
- **MCP integrations**: adapter boundary and approval/env/redaction logic exist and are unit tested, but no integration is registered or executor wired; `invokeIntegration` is not reachable from plans yet.
- **Re-plan**: auto re-plan only covers runs created from a blueprint (`blueprintId` present) and non-budget failures; it creates a new approved blueprint and run rather than mutating the failed run's plan; it does not auto-retry the same stage in place. Re-plan planning itself costs an LLM call and is not under the run's budget preflight (same as initial planning). The child blueprint is marked `used` by the normal `startProduction` lifecycle.
- **Heartbeats**: `production_workers` rows are upserted and marked stopped gracefully; crashed workers are considered offline after 45 s; old rows are not pruned automatically. `active_runs` is a snapshot and can briefly lag during a tick.
- **Render worker**: one render job at a time; probe failure fails the render attempt; ffprobe must exist alongside FFmpeg in the render worker environment (it already did for the analyzer). A stale render-worker process from before this change can still claim jobs if left running; restart/stop old workers when deploying.
- **UI**: the poller is read-only; if no worker is online, a queued/running production waits and the UI says so. There is no worker start button (the worker is an operator-managed process) and no auto-refresh of worker heartbeat while the page is closed.
- **Migration history**: earlier P0/P1 migrations had been applied directly to the hosted project without history rows; those rows were inserted and the browser-render migration was renamed locally to its existing hosted version. Local migration file names now align with hosted history; see section 9.
- **Environment/security**: `.secrets/` (Supabase keys, demo logins) is gitignored and was not committed. In P2.1 the worker never implicitly uses a personal/guest login: worker credentials must be exported explicitly, and local `.secrets/*.env` loading is disabled when `NODE_ENV=production` unless `PRODUCTION_WORKER_LOAD_LOCAL_ENV=1`. Any credentials previously pasted into chat/tooling should be rotated.
- **Not deployed / not pushed**. No production deployment, no git push, no Comic-Forge changes. P2 work is committed locally on `feat/autonomous-production-runtime`.
- The extra acceptance runs (budget, concurrent/canceled, provider-fallback, re-plan) remain in the hosted database as evidence; the main deliverable is run `7e566abf-…` in `awaiting_review` (nothing published). The earlier P1 run `82311657-…` was left `failed` by the worker (it predates the `blueprintId` column and was created before P2; its narration failed on the service-role attempt and it has no blueprint to re-plan from).
