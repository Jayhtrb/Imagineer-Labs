# Batch 2 Integration — Rigby2D · Explainer Video

Status: **integrated and verified on this host** (macOS Intel, 2026-12-20). No schema migrations were added; one data-only migration seeds two built-in Skill Library technique entries (`20261230000000_batch2_engine_skills.sql`). The existing capability registry, blueprint planner, production orchestrator, browser-renderer worker, render worker, connectors queue, storage buckets and API Hub flows are reused unchanged.

Guiding split: **Explainer Video renders editorial scene clips through the existing browser renderer, Rigby2D rigs/animates/exports original 2D skeletal characters on the production worker, and Imagineer's existing AI Director, Blueprint, catalogue and bridge coordinate both.**

## 1. What was integrated

| Capability                                      | Kind                                           | Where it runs                                                                  | Availability on this host                                                                                                                                                  |
| ----------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `explainer.video` — Explainer Video (MIT)       | Scene engine (`kind: animation`)               | Existing `services/browser-renderer` worker, isolated Chromium + FFmpeg        | **Available** — 132 vendored styles, 8 categories, 16:9 + 9:16                                                                                                             |
| `rigby2d.animate` — Rigby2D (MIT OR Apache-2.0) | Character-animation engine (`kind: animation`) | Production worker, allowlisted Rigby2D CLI subprocess in an isolated workspace | **Available** — CLI/inspect/rig/animate + sprite-sheet/skeleton export. Optional `rigby render` video path not installed (needs Playwright in the Rigby2D folder + FFmpeg) |

Both are registered in the existing Capability Registry (`apps/web/src/lib/production/capabilities.ts`), described in the Capability Catalogue (`apps/web/src/lib/production/catalogue.ts`), selectable by the AI Director in Capability Blueprints, visible on `/capabilities`, and surfaced in the Studio/Connectors UI. Neither replaces the AI Director, Video Core, FFmpeg, render worker, Browser Studio, or the production pipeline.

### Reused infrastructure (no duplicate systems)

- **Capability registry / catalogue / blueprints** — ordinary entries; no second registry.
- **Production orchestration + persistence** — `explainer.video` is a scene engine allocated by the blueprint planner and rendered as normal `scene_production` clips; `rigby2d.animate` is an optional auxilliary animation stage (existing `research` stage type, after `delivery`) whose failures are soft and do not block the final video. Results/events/artifacts use existing production tables and `production_assets`.
- **Browser rendering** — `explainer.video` runs inside the existing `services/browser-renderer` worker. No new worker, queue, Chromium install or storage bucket. The DB engine value stays `browser_scene`; the queued HTML carries an `imagineer-explainer-spec` marker so no migration is needed.
- **Artifacts** — Rigby2D outputs are uploaded to the existing `connectors` bucket and referenced through `production_assets` (`agent-artifacts.ts`). Explainer clips are stored in `browser-renders` as before.
- **Connectors / MCP** — the existing `services/batch1-bridge` MCP server gained `rigby2d_status`, `rigby2d_run` and `rigby2d_character`; a Rigby2D MCP (stdio) Connectors preset exposes Rigby2D's own tool server. Hermes can call these tools through the same `imagineer` MCP server.
- **Skill Library** — `20261230000000_batch2_engine_skills.sql` (data-only) inserts global built-in technique skills “Explainer Video Style Direction” and “Rigby2D Character Animation” so the AI Director can select them as creative guidance.
- **Credentials** — no new provider keys; Rigby2D and Explainer Video are local engines.

## 2. Explainer Video

**Upstream:** https://github.com/doorlessai/explainer-video — MIT, © 2026 Crazy Mei. Pinned commit `47369c4ae24036b039a5edf14ee260b03a516355`.

**Vendored subset:** `apps/web/vendor/batch2/explainer-video` (inside the web app project root so Next.js `outputFileTracingIncludes` bundles it into serverless functions; Rigby2D remains at the repo-level `vendor/batch2/rigby2d` because it runs on the worker host).

- `core/runtime/*.js` — deterministic `ExplainerStage`, motion, cinema, physical-world, primitives, shaders, three helpers.
- all 132 `styles/<id>/{style.json,STYLE.md,demo/index.html}` — 8 stations (`01-product-launch`, `02-viral-shorts`, `03-ai-tech`, `04-documentary`, `05-finance-maps`, `06-science-3d`, `07-courses-books`, `08-creative-brand`).
- minimal `node_modules/three` 0.170.0 (MIT): `build/three.module.js` and the three `examples/jsm` modules the demos import.
- Not vendored: upstream Playwright CLI renderer, MCP server, gallery scripts, docs site, README assets.

**How a render works**

1. The planner selects `explainer.video` for one or more scenes (optionally per scene `explainerStyle` / `styleId`). `buildSceneHtml()` (`apps/web/src/lib/production/creative-engines/html.ts`) emits a small capture document with the chosen style id and aspect; if no style is given it selects deterministically by scene index.
2. `browserSceneCapability` queues the document through the existing `browser_render_jobs` queue. The DB `engine` remains `browser_scene` (no migration).
3. The browser-renderer worker detects the `imagineer-explainer-spec` marker and calls `renderExplainerScene()` (`services/browser-renderer/src/explainer.ts`). It:
   - starts a loopback-only HTTP server (`127.0.0.1`, random port) serving only `styles/`, `core/runtime/` and `node_modules/three/` from the vendored root;
   - opens the style demo with `?aspect=16:9|9:16&capture=1` in the same isolated Chromium (`launchIsolatedBrowser`) with external network blocked;
   - waits for `window.READY === true && typeof window.seekTo === "function"`;
   - drives `window.seekTo(frame / fps)` per frame, screenshots PNG, streams to FFmpeg H.264 (loops the demo if the production scene is longer than the demo's `DUR`);
   - the worker then runs its existing media probe (`width/height/fps/duration`), uploads to `browser-renders` and records the clip as a normal production scene clip.
4. Existing mixed assembly, narration, images, subtitles and rendering continue unchanged.

**Studio (`/explainer`, no new route)**

- A new "Explainer Video style library" panel lists all 132 styles with search, category filter, palette chips, 16:9 / 9:16 toggle and a live same-origin preview.
- Preview is served by `/sandbox/explainer-video/styles/[styleId]/demo` (same-origin, strict CSP, frameable via the existing `/sandbox/*` rule) with runtime files proxied by `/sandbox/explainer-video/files/[...path]` (allowlisted to `core/runtime` + `node_modules/three`, auth required, traversal-blocked). The demo HTML is rewritten to point imports at that proxy; the upstream files themselves are unchanged.
- "Render with this style" queues a normal browser-render job via a server action (`submitExplainerStyleRenderAction`); recent renders/status/download reuse the existing `ExplainerJobList`.
- The previous 4 hand-written templates remain unchanged below the style library.

**Verified on this host**

- `renderExplainerScene` rendered `vox-halftone` at 640x360, 10 fps, 20 frames → H.264 `2.000s`, probed `640x360 10/1`, frame inspected and shows the style's real Vancouver relief-map scene.
- Unit tests: marker parsing (16:9/9:16, injection rejection), vendored runtime resolution, `buildSceneHtml` override/unknown-style rejection.
- All 132 styles are present, all declare `supports: ["16:9","9:16"]`.

**Limitations / follow-ups**

- The 132 upstream templates are self-contained demo scenes (hardcoded code + inline data). This batch integrates them as a **style-clip library**: the rendered clip shows each style's built-in demo content. Per-production copy injection into arbitrary style code is not implemented; authoring production-specific content in a chosen style is a natural follow-up through Browser Studio / Hermes using the style's `STYLE.md` + skill.
- Production scenes longer than a style demo loop the demo; scenes shorter render the opening portion.
- Style previews load WebGL via SwiftShader in headless containers; local previews require a WebGL-capable browser.

## 3. Rigby2D

**Upstream:** https://github.com/jaisurya-dev-art/rigby2d — MIT OR Apache-2.0, © 2026 jaisurya-dev-art. Pinned commit `d073a787bac5f4545b0e7baf3172d0ae1a1256b7` (v0.6.2).

**Vendored subset:** `vendor/batch2/rigby2d`

- `bin/rigby.js`, `src/cli`, `src/core`, `src/mcp`, `src/editor`, `src/webgl`, package metadata and licences. Excluded: `src/splash` (community/Mammoth splash art), editor demo-source modules (`demos.js`, `demo-sources-*.js`, `demoui.js`), `whatsnew` media, the Tauri desktop shell, website, tests and game runtimes.
- **Not vendored / never used:** the Rigby2D demo content (NILA / Rigbytron characters, scene demo, Mammoth, exported demo skeletons/atlases) which is under `DEMO-LICENSE.md` and may not be used in products. The Tauri desktop shell, website, tests and game runtimes are not included.

**Adapter:** `packages/agent-tools/src/rigby2d.ts`

- `rigby2dStatus()` — live availability: vendored CLI, Node >= 20, FFmpeg, optional Playwright (`videoRenderAvailable`), sprite export availability, licence.
- `runRigby2d()` — spawns `node bin/rigby.js <command> …` with no shell, allowlisted commands (`inspect`, `rig`, `animation`, `pose`, `validate`, `convert`, `export`, `run`, `render`, `tools`, `call`), isolated `HOME`/`TMPDIR` workspace, wall-clock timeout, bounded output, `--json` parsing. Every path-like argument is resolved and rejected if outside the workspace (`assertRigby2dArgsInsideWorkspace`); URLs are rejected.
- `packages/agent-tools/src/rigby2d-project.ts` — dependency-free ZIP + PNG writer that generates an **original** geometric mascot work file (“Nova”, 7 bones, 6 slots, `idle` + `wave` clips, 4 generated PNG parts). It duplicates no upstream demo artwork or licence-restricted content.

**Capability `rigby2d.animate`** (`apps/web/src/lib/production/capabilities.ts`)

1. Input source (first present): `project_base64` (a `.rigby` work file), `skeleton` (Spine-compatible skeleton JSON converted by `rigby convert`), or an original generated character.
2. Optional `operations: [{tool, args}]` — allowlisted Rigby2D MCP tools (`add_bone`, `set_bone_setup`, `add_animation`, `set_bone_key`, `add_turn`, `set_turn_key`, `add_face_control`, `lip_sync`, `retarget_animation`, `autorig`, `batch_edit`, …), run as `rigby call <tool> <json>` with `path` forced to the isolated project.
3. `rigby validate --json`; invalid projects fail clearly.
4. Export: `spritesheet` (default; frames + JSON, `fps` 15 default, `animations` optional), `json`/`skel` skeleton + packed atlas, or `defold` model.
5. Optional `render_video` runs `rigby render --engine chromium --allow-software` only when the optional Playwright + FFmpeg path is installed; otherwise it records a `skipped` result and the export stands.
6. Outputs are persisted to the `connectors` bucket + `production_assets`; the run is recorded in stage output/events.

**MCP bridge / Connectors**

- `services/batch1-bridge`: `rigby2d_status`, `rigby2d_character` (create original `.rigby` in a shared workspace), `rigby2d_run` (allowlisted CLI command, artifacts returned as MCP resources); `batch1_status` now also reports `rigby2d`.
- Connectors page: "Batch 2 character animation (Rigby2D)" card adds Rigby2D's own MCP server preset (`RIGBY2D_NODE`, `IMAGINEER_RIGBY2D_MCP`, `IMAGINEER_RIGBY2D_ROOT`). The existing Batch 1 bridge description lists the new tools.

**Verified on this host**

- Generated `nova.rigby` → `rigby validate` valid, `rigby inspect` 7 bones / 6 slots / 2 animations / 4 images, `rigby call add_animation` adds `blink`, `rigby export --format spritesheet --animation idle` wrote 24 frames (atlas PNG + JSON).
- Path-escape and URL arguments rejected by the adapter.
- Tests: generator + vendored CLI inspect/validate/export; workspace escape blocking.

**Limitations / follow-ups**

- `rigby render` video output needs Playwright installed in the Rigby2D folder (`npm install` + `npx playwright install chromium`) and a GPU or `--allow-software`; the default integration uses the official sprite-sheet/skeleton exporters, which need no npm install. MP4 H.264 via Rigby2D also requires an `ffmpeg` with NVENC on the chromium path; `.webm`/`.png`/`.gif` avoid NVENC.
- Rigby2D clips are not yet auto-inserted into the Video Core timeline; they are persisted as production assets and usable via the asset library. Direct timeline placement is a follow-up.
- Character generation on empty input produces the original Nova mascot; production-specific characters should supply a `.rigby` project or skeleton JSON (or use Hermes/CLI-Anything to author one). The Rigby2D editor/Tauri GUI is intentionally not embedded.

## 4. AI Director / Blueprint wiring

- `SCENE_ENGINE_IDS` (`packages/production/src/scene-engines.ts`) gained `explainer.video` → automatically registered as a capability, included in catalogue prompts, allocated scenes by the blueprint planner, and eligible for Director technique selection and policy fallbacks.
- The blueprint prompt (`apps/web/src/lib/production/blueprints.ts`) and planner prompt (`apps/web/src/lib/production/planner.ts`) describe both engines. `explainer.video` scenes may carry `explainerStyle`; the planner passes per-scene `sceneStyles` to the capability.
- `rigby2d.animate` is an optional sidecar stage (`character_animation`, after `delivery`) in `packages/production/src/blueprint.ts`, selected only when the Director requests it. It never blocks the core pipeline.
- The generic `character.animate` placeholder remains unavailable and now points to `rigby2d.animate`; no false “no character engine” gap.

## 5. Configuration

No new web-app secrets or database migrations. Environment variables (all optional):

- `EXPLAINER_VIDEO_ROOT` — override the vendored Explainer Video root for the browser-renderer worker and the web preview route. Defaults to `apps/web/vendor/batch2/explainer-video`.
- `RIGBY2D_NODE` — Node binary used for the Rigby2D CLI (default: auto-probe Node 20/22/24, then the current process Node). Node 26.6 on this host crashes the CLI with `std::bad_alloc`; the adapter probes candidates and picks a working Node automatically, and reports a clear reason if none exists.
- `IMAGINEER_RIGBY2D_ROOT` — override `vendor/batch2/rigby2d` for the production worker.
- `IMAGINEER_RIGBY2D_MCP` / `RIGBY2D_NODE` — Connectors preset for Rigby2D's MCP server.
- `CHROMIUM_PATH`, `FFMPEG_PATH` — existing browser-renderer/worker settings (unchanged).
- `BROWSER_RENDER_ENABLED=true` — existing switch required for browser scene engines.
- Apply the new data-only migration to seed the two built-in skills (optional for rendering; required for Skill Library discovery).

Setup/verification script: `bash scripts/setup-batch2.sh` (checks vendored engines, Node, FFmpeg, optional Playwright; prints usage). Re-vendor script: `bash scripts/batch2/vendor-engines.sh`.

## 6. Files added / changed

**Added**

- `apps/web/vendor/batch2/explainer-video/**`, `vendor/batch2/rigby2d/**`, `vendor/batch2/README.md`, `vendor/batch2/NOTICE.md`
- `apps/web/src/lib/explainer-video/styles.ts`
- `apps/web/src/app/sandbox/explainer-video/styles/[styleId]/demo/route.ts`
- `apps/web/src/app/sandbox/explainer-video/files/[...path]/route.ts`
- `apps/web/src/app/(app)/explainer/_components/explainer-style-gallery.tsx`
- `services/browser-renderer/src/explainer.ts`, `services/browser-renderer/src/explainer.test.ts`
- `packages/agent-tools/src/rigby2d.ts`, `packages/agent-tools/src/rigby2d-project.ts`, `packages/agent-tools/src/__tests__/rigby2d.test.ts`
- `scripts/setup-batch2.sh`, `scripts/batch2/vendor-engines.sh`
- `docs/BATCH2_INTEGRATION.md`
- `supabase/migrations/20261230000000_batch2_engine_skills.sql` (data-only: two built-in skills)

**Changed**

- `packages/production/src/scene-engines.ts` — added `explainer.video`.
- `packages/production/src/blueprint.ts` — `rigby2d.animate` sidecar stage.
- `apps/web/src/lib/production/capabilities.ts` — `rigby2d.animate` capability; `explainer.video` description + style overrides; `character.animate` guidance.
- `apps/web/src/lib/production/catalogue.ts` — `explainer.video` + `rigby2d.animate` entries; `character.animate` alternatives.
- `apps/web/src/lib/production/creative-engines/html.ts` — `explainer.video` scene HTML marker.
- `apps/web/src/lib/production/planner.ts` — technique prompt/fallback, `explainerStyle` field and per-scene style mapping.
- `apps/web/src/lib/production/blueprints.ts` — Director guidance for both engines.
- `apps/web/src/app/(app)/explainer/page.tsx`, `actions.ts` — style library + render action.
- `services/browser-renderer/src/render.ts` (exported encode helpers), `worker.ts`, `config.ts` — explainer render branch + `EXPLAINER_VIDEO_ROOT`.
- `services/batch1-bridge/src/index.ts` — Rigby2D tools and status.
- `apps/web/src/app/(app)/connectors/page.tsx` — Batch 2 card + updated bridge tool list.
- `apps/web/src/lib/production/creative-engines/html.test.ts` — explainer tests.
- `THIRD_PARTY_NOTICES.md`, `docs/VIDEO_TOOLS.md`.

## 7. Verification run on this host (2026-12-20)

- `tsc --noEmit`: `@imagineer/agent-tools`, `@imagineer/browser-renderer`, `@imagineer/production`, `apps/web` — all pass.
- Vitest: `packages/production` 78/78; `packages/agent-tools` rigby2d 2/2; `services/browser-renderer` explainer 3/3; `apps/web` creative-engines 5/5.
- Real Explainer Video render through `renderExplainerScene` (`vox-halftone`, 640x360, 10 fps, 20 frames): H.264, 2.000s, probed `640x360 @ 10/1`, frame visually verified. Wall time ~16s on this Intel Mac with SwiftShader.
- Real Rigby2D workflow through the adapter: generated original character → validate → MCP-tool edit (`add_animation blink`) → sprite-sheet export (24 frames).
- No schema migrations added (only the data-only built-in skill seed). No commit/push/deploy performed.
