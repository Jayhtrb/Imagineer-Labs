> **Wave 1.3 update:** Browser Studio inspection now uses the multi-frame `studio_inspect` engine (opening/early/mid/late/closing frames plus text-overflow, motion/frozen, runtime and defect diagnostics) with targeted AI repair; `studio_preview` remains for quick single-frame previews. Production QA now also validates final-video audio continuity and visual progression. See [WAVE1_3_PRODUCTION_INTELLIGENCE.md](WAVE1_3_PRODUCTION_INTELLIGENCE.md).

# Wave 1.2 — AI Browser Studio

Status: implementation on branch `feat/ai-browser-studio-wave1-2` (from Wave 1 commit `c2c15ddbcafaa6911d2fafac9c0c5473a08a1294`). No deploy, no merge, no push. Wave 1 capabilities and the P0–P2.1 production runtime are preserved; Comic-Forge is untouched.

Wave 1.2 adds a browser-native creative studio on top of the existing isolated `services/browser-renderer` worker and the existing mixed-render production pipeline. **No second rendering service was created.** Autopilot and Interactive Studio share the same project versions, HTML/CSS/JS documents, isolated browser previews, frame renderer, validation and storage.

## 1. Architecture

```
                      ┌──────────────────────────────────────────────┐
                      │  AI Browser Studio (Next.js app, workspace RLS)│
                      │  projects → immutable versions → previews/clips│
                      └───────────────┬──────────────┬───────────────┘
   Interactive Studio (UI)            │              │            Autopilot (AI Browser Agent)
   preview iframe (sandboxed)         │              │            structured LLM output only:
   manual edit → new version          │              │            files.html/css/js + packages
   AI change request                  │              │            inspect → repair loop
   hand to Autopilot ─────────────────┘              │                    │
                                                     ▼                    ▼
                     browser_render_jobs queue (existing table + worker)
                     engine: browser_scene | hyperframes | studio_preview
                                                     │
                                       services/browser-renderer (isolated Chromium)
                                       network-blocked, no secrets, single job per worker
                                       studio_preview: PNG + diagnostics (luma, DOM, errors)
                                       browser_scene: deterministic frame render → MP4
                                                     │
                                       browser-renders bucket (PNG previews + MP4 clips)
                                                     │
               production orchestrator scene_production: capability browser.studio
               (saved Studio version hand-off, or Autopilot generation per scene)
                                                     │
               existing mixed assembly: render worker replaces scene slot with
               validated browser clip, copies audio + subtitles from composition render,
               probes final MP4 → QA → delivery (AWAITING_REVIEW)
```

## 2. Persistent versioned projects

Migration `20261225000000_browser_studio.sql` (applied and recorded in hosted migration history):

- `browser_studio_projects`: workspace-scoped project (name, description, brief, kind, template_id, control_mode `ai|manual`, status `draft|ready|archived`, `current_version_id`, metadata).
- `browser_studio_versions`: **immutable** snapshots — `version_number`, source (`template|ai|ai_repair|manual`), parent version, title/subtitle, `files {html, css, js}`, allowlisted `packages`, partial `data`, 1920×1080/30fps defaults with configurable duration/dimensions, preview job/status/screenshot/diagnostics, render job/status/clip/probe. Unique `(project_id, version_number)`.
- `browser_studio_agent_runs`: AI session/audit log (mode, status, prompt, report, model/provider, attempts, usage/cost, version link, timestamps).
- RLS: all three tables are workspace-member scoped (`private.is_workspace_member`); deletion of projects/versions is admin-only; agents/versions created by the production worker act under a member session for the run creator; storage reads go through signed URLs.
- `browser_render_jobs.engine` now accepts `studio_preview`; `browser-renders` bucket accepts `image/png` in addition to `video/mp4`. Previews are stored at `<workspace>/<job>.png`, clips at `<workspace>/<job>.mp4`.
- No changes to `production_runs`, `render_jobs`, `production_assets` or Wave 1 tables beyond the engine check constraint.

Save / reopen / duplicate / resume: every save or AI attempt is a new version with parent linkage; the project `current_version_id` advances; list + editor pages reopen persisted state; duplicate clones all versions with parent remapping; the editor can open any historical version and branch a new save/AI edit from it.

## 3. Browser workspace and runtime

- `apps/web/src/lib/browser-studio/runtime-source.ts` — the in-page `STUDIO` runtime. It owns the frame clock for both modes:
  - deterministic render (`spec.preview !== true`): boots at t=0, listens for the existing `imagineer:frame` events, sets `__IMAGINEER_FRAME__/__IMAGINEER_SECONDS__`, seeks every paused GSAP timeline on `window.__timelines`, pauses/seeks CSS/WAAPI animations, and calls `STUDIO.onFrame(seconds, progress)` callbacks;
  - live preview (`spec.preview === true`): a requestAnimationFrame loop maps wall-clock time through the same seeking pipeline, so what users preview is the same code path that renders.
  - runtime exceptions are routed to `window.__IMAGINEER_ERROR__` and fail deterministic renders.
- `apps/web/src/lib/browser-studio/html.ts` — pure `buildBrowserStudioHtml({files, spec})`: CSP, base CSS, spec injection, STUDIO runtime, allowlisted package runtimes (GSAP 3.15, Three.js r160, React 19 + ReactDOM, PixiJS 7.4.3, Anime.js 5.1.0), user CSS/HTML/JS, boot script. Rejects external http(s) URLs, `<script src>`, external imports, oversize input (6 MB files / 9.5 MB document), invalid packages; output stays under the 10 MB scene-core cap.
- `packages`: in-page globals only — `window.gsap` (paused timelines at `window.__timelines`), `window.THREE` (Three.js r160), `window.React`/`window.ReactDOM` (`createRoot`, `flushSync`), `window.PIXI` (PixiJS 7.4.3, WebGL; drive `app.renderer.render(app.stage)` from `onFrame`), `window.anime` (Anime.js 5.1.0; paused timelines `.seek(seconds * 1000)` from `onFrame`). React scenes use `React.createElement` and `flushSync` per frame (no JSX/transpiler). GSAP source is the Wave 1 vendored GSAP; Three.js r160 and a React 19 browser bundle are vendored under `vendor/studio/` with licenses (`vendor/studio/NOTICE.md`, `scripts/studio/build-runtimes.mjs`). PixiJS/Anime.js were added in the Video Tools follow-up; manual saves can tick the packages to inline.
- Live preview: server-built `srcDoc` iframe with `sandbox="allow-scripts"` only (no same-origin, forms, popups, navigation, storage or parent access) and CSP `default-src 'none'`; no network at all. The same document builder feeds preview and render.
- Screenshot capture: `Capture screenshot` queues a real `studio_preview` job in the isolated worker; see section 4.

## 4. Browser renderer extension (`services/browser-renderer`)

Existing worker/queue extended, not replaced:

- New engine `studio_preview`: loads the Studio HTML in the same isolated, network-blocked Chromium context (shared helpers extracted from `render.ts`), performs the readiness handshake, seeks to a deterministic preview frame (~35% of the duration), takes one PNG screenshot, and reports diagnostics: `ok`, `nonBlank`, `meanLuma`, `lumaStdDev`, `pageErrors`, `runtimeError`, `domText`, `elementCount`, `canvasCount`, byte size, preview frame. Blankness is measured from the real screenshot (ffmpeg scale to 64×36 RGB24 → Rec. 709 luma mean/stddev; blank if stddev < 4). Page/runtime errors are returned in diagnostics (not thrown) so the agent can repair; browser crashes/timeouts still fail the job.
- Video render (`browser_scene`) remains the deterministic frame loop → FFmpeg H.264; the preview and video renderer share launch/isolation/readiness code.
- WebGL/Three.js: software WebGL flags (`--enable-unsafe-swiftshader --use-angle=swiftshader`) were verified in the local headless shell; see EVIDENCE_WEBGL. Canvas2D/HTML scenes are unaffected where accepted by the local test.
- Same timeout/cancellation/progress/retry/timeout semantics as Wave 1; preview jobs upload PNG, video jobs upload MP4, each job row carries `media_probe`; `studio_preview` never runs video validation or claims a video render.

## 5. Animation capabilities and templates

`apps/web/src/lib/browser-studio/templates.ts` provides original, self-contained, deterministic projects and metadata (`id`, `name`, `description`, `category`, `packages`, default duration, `build()`), all using the `STUDIO` runtime and inline SVG/Canvas/CSS only:

1. `stick-figure` — stick-figure animated explainer (Canvas 2D, priority example).
2. `kinetic-typography` — kinetic typography with paused GSAP timelines (priority example).
3. `infographic` — animated infographic with bars/stat counters/SVG reveals (priority example).
4. `two-d-character` — 2D character with articulated motion.
5. `whiteboard` — hand-drawn SVG stroke reveal.
6. `svg-canvas` — SVG + Canvas hybrid motion graphic.
7. `three-scene` — 2.5D/Three.js scene using allowlisted `three`.
8. `cinematic` — camera move / layered transition composition.

Each template builds at the Studio's default 1920×1080/30fps and adapts to the scene duration via `STUDIO.duration`/`progress`; the builder is exercised in unit tests and the priority examples are rendered and visually inspected (section 10).

## 6. AI Browser Agent (Autopilot + AI change requests)

`apps/web/src/lib/browser-studio/agent.ts` — provider-agnostic, structured-output only:

- Inputs: creative brief (generate) or change request (edit), kind/template hint, duration. Output schema is strictly `{title, subtitle, summary, packages, files:{html,css,js}, notes}` (or repair variant); it is validated with Zod + the Studio builder before any version is created.
- **No shell, filesystem, network or tool access.** The model cannot execute commands, read/write files, browse, fetch, install packages or call APIs. Its only capability is emitting project files, which are stored through workspace-scoped DB writes and run only inside the isolated browser worker / sandboxed iframe. Packages are allowlisted; external URLs/imports/scripts are rejected; browser network is blocked by both CSP and the worker route abort; CSP also blocks storage/network in preview.
- Loop: generate/edit → validate → save immutable version → `studio_preview` inspection in the isolated browser → deterministic defect analysis (runtime/page errors, blank frame, no visible content) → repair prompt with the diagnostics and current files → save repair version → inspect again (default 2 repairs) → optional validated clip render. Agent run/report/usage persisted; project becomes `ready` only after a passed inspection; failures keep a draft with diagnostics and report.
- Autopilot's clip render uses the same deterministic frame renderer and validates probe dimensions/fps/duration before marking the version's clip done. The Agent's report lists what was created, inspections/repairs, luma/runtime evidence, rendered clip and known limitations.
- The agent uses the workspace's healthy chat model via the existing API Hub/production LLM layer (mock connections are filtered out by the existing provider-safety path); provider pricing/cost follows existing unpriced-usage rules, and every LLM call is recorded.
- Explicit separation: templates/manual edits do not call an LLM; production vs mock model connections follows the existing P2.1 provider-safety rules (test/mock providers are never used for production planning/generation unless the existing explicit test allowance is set by the runtime, which browser studio does not add).

## 7. Interactive Studio

Routes: `/studio/browser` (project list, templates, AI Autopilot create, blank project, duplicate) and `/studio/browser/[projectId]` (editor). Navigation entry added under Studio.

- Open a browser workspace: project list with preview thumbnails, control mode, status and version count.
- Live preview: sandboxed iframe with the animation running looped; browser screenshot and diagnostics from the isolated worker alongside it.
- Edit content: HTML snippet / CSS / JS editor tabs with title/subtitle; `Save as new version` writes an immutable manual version, switches to manual control, validates through the builder and queues a preview. Manual edit never calls an LLM.
- Request AI changes: prompt form (enabled in AI control); the agent edits the selected version, inspects/repairs and saves version(s); control can be switched with `Take manual control` / `Switch to AI control`.
- Capture screenshot / Render clip: real worker jobs with wait/feedback; validated clip plays inline from a signed URL; a diagnostic summary (non-blank, luma, canvas/DOM counts, errors) is shown.
- Version history: every version links via `?version=`; view any older version and save/AI-change from it as parent. Agent run reports are listed.
- Hand completed scenes to Autopilot: `Hand to Autopilot` re-inspects the selected version, then creates a real production run (see section 8) and links to `/productions/<runId>`.

## 8. Orchestration integration

- `browser.studio` is registered as a scene engine/capability (`SCENE_ENGINE_IDS`, capability registry, catalogue entry, AI Director blueprint + P0 planner prompts, resolver stage allocation). It is listed as an available browser scene engine for scene_production; the AI Director chooses it when browser-native AI animation is appropriate or when the user asks for Browser Studio. Wave 1 engine ordering and existing selection behaviour are preserved (browser.studio is appended; explicit hand-off pins scene 1).
- Capability execution:
  - **Hand-off input** (`studioProjectId`, `studioVersionId`, optional `sceneIndexes` from the hand-off; default scene 0): the saved immutable version is rendered for the assigned slot length/dimensions/fps; no AI generation is needed.
  - **AI Director selection without a saved project**: for each assigned scene (max 2 in one Autopilot stage; otherwise split/hand-off), the agent generates + inspects + repairs a fresh project from the storyboard scene brief and narration, then renders it as the scene clip. Failures are non-retryable `CapabilityError`s, allowing the existing P2 auto-replan fallback to select another Wave 1 engine; the report is logged.
  - Validated clips are registered as `production_assets` (video, provenance includes Browser Studio project/version, browser job and probe), returned in the existing `scene_clips` shape, and consumed by the existing mixed render worker. Existing `images`, `audio.narration`, subtitles, HyperFrames and Wave 1 engines are untouched and can be mixed in the same run.
- Hand-off: `handoffStudioProjectToProduction` re-inspects the selected version, builds a normal production brief (short 2-scene brief, Browser Studio scene 1 + generated still scene 2, narration, 16:9, target 10–24 s), and calls `startProduction` with `browserStudio: {projectId, versionId, sceneIndexes:[0]}`. `startProduction` keeps the AI Director's real script/storyboard/narration/image planning, then pins the scene_production stage to capability `browser.studio` using the saved version and updates plan capabilities/storyboard requirements consistently. The normal persistent worker executes it; the render worker performs mixed assembly, copies audio/subtitles, validates streams/duration and QA; delivery ends at **AWAITING_REVIEW** (never auto-publishes).
- Mixed rendering fixed-timeline rules from Wave 1 apply unchanged: browser clips are rendered for the post-narration scene slot; no retiming after rendering; duration tolerance is evaluated and out-of-tolerance runs fail explicitly. Wave 1 mixed assembly/QA (`scene_clips`, `mixed_assembly`, audio/subtitle/stream checks) continues to validate Browser Studio clips.
- Direct Studio clip render (outside production) uses the same `browser_scene` worker and validates probe width/height/fps/stream/duration; it is stored on the version and never auto-published.

## 9. Security, reliability and limits

- Isolated browser execution: every preview/clip runs in a fresh Playwright browser context in the browser-renderer worker with `serviceWorkers: "block"` and a route abort for all non-document/data/blob/about requests. The worker has no app secrets exposed to pages; browser pages never receive Supabase keys (injected HTML contains only the project code/spec and allowlisted runtimes). The interactive preview runs in a sandboxed iframe without same-origin.
- No unrestricted shell/filesystem/network for the agent: fixed allowlisted LLM tool surface (none) + JSON project output; no dynamic imports/external URLs/scripts accepted by the builder; preview/render network blocked.
- Package access: only gsap/three/react allowlisted vendored runtimes; no npm install at runtime; no arbitrary CDN.
- Resource limits: scene-core (≤10 MB HTML, dimensions ≤7680×4320, fps ≤120, ≤108000 frames); Studio builder (≤6 MB files, ≤9.5 MB document, title/subtitle caps, duration caps in UI/DB); worker `RENDER_TIMEOUT_MS` (default 900 s) and capability/Studio wait timeouts (`STUDIO_PREVIEW_TIMEOUT_MS` default 120 s, `STUDIO_CLIP_TIMEOUT_MS` default 600 s); agent repairs capped (≤3, default 2); agent autopilot scene cap 2 per stage; browser worker serial queue (one job per worker; horizontal scaling by adding workers); screenshot analysis uses a small 64×36 sample. Container/cgroup CPU/memory/disk limits remain deployment responsibilities (not enforced in-process); the browser worker runs as a dedicated isolated container/VM, not general app compute or serverless.
- Session cleanup/failure recovery: each job creates a temporary work dir removed in `finally`; browser/context closed in `finally`; failed/timed-out jobs mark failed; agent keeps draft versions on failure; project/version state is persisted, and preview jobs can be retried by capturing again; production stage retries/replan follow P2.1. Handoff requires a fresh passed inspection. Preview and clip job statuses are stored on the version; stale queued jobs can be re-driven by re-capturing/re-rendering.
- Workspace permissions: RLS on projects/versions/agent runs; storage reads via signed URLs; member role required for actions; admin-only deletes; production capability runs under the member worker session and records audit rows.
- Production vs mock: no mock browser engine; browser job rows are real worker executions; preview diagnostics must be `ok` + non-blank; a launched browser or HTTP 200 is never treated as a successful animation. Video acceptance uses ffprobe validation on real outputs. Agent LLM uses existing healthy API Hub connections with the same provider-safety rules.
- Not auto-publishing: delivery remains `AWAITING_REVIEW`.

## 10. Live evidence

### A. Working template examples (real browser-renderer clips, visually inspected)

All three were created through the normal Browser Studio service path (workspace project → immutable version → `studio_preview` inspection → `browser_scene` frame render), stored in `browser-renders` and viewed as extracted frames.

1. **Stick-figure animated explainer** — project `e4281197-1dee-481d-b3b4-53e9165b4903`, version `afc44d27-827f-496b-ab5d-bba9ca5c22f7` ("The Big Idea — A Stick-Figure Explainer", 6 s). Preview: `ok=true`, non-blank, mean luma 233.33, stddev 28.07, no page/runtime errors, 1 canvas. Clip job `6e8849c1-7ca6-4182-9da9-14261e05ea16`: 1920×1080, 30 fps, 6.000 s, 467,088 bytes, h264. Visual: `/tmp/wave12-stick-final-2.1.png` (walking/pointing stick figure, idea card, bulb, step pills, headline). Local clip: `/tmp/wave12-stick-final.mp4`.
2. **Kinetic typography** — project `08e33630-82e8-472a-b8cf-04a0b1d94c6e`, version `57e30c55-94a7-48e8-a6fe-dffcc3e16223` ("Make It Move", 6 s, GSAP timeline). Preview non-blank, luma 49.38/64.99, DOM text `MAKE / it / MOVE. / Ideas land when they move.` Clip job `33654e45-4191-458b-b50d-d13f7b740af6`: 1920×1080, 30 fps, 6.000 s, 716,646 bytes. Visual: `/tmp/wave12-kinetic-4.0.png`. Local clip: `/tmp/wave12-kinetic.mp4`.
   - **AI change request** on this project: version 2 `293b2b90-a58f-4bc4-bda0-ebe485e8524e`, agent run `de0dd519-7ce1-409c-9f75-8b05d0522b29`, 1 inspection / 0 repairs; the live preview diagnostics DOM text became `IDEAS / in / MOTION. / Good ideas move people.` — a real LLM edit of the browser project, inspected in the isolated worker.
3. **Animated infographic** — project `da50e9fd-e2a0-4973-af2a-a037f29349fa`, version `0cc7582e-5d6b-4608-99d2-235c17c2608e` ("Impact Report 2026", 6 s). Preview non-blank, luma 234.75/27.56, no errors. Clip job `208ef94f-7c3f-4bae-9f8c-dafbef729ed2`: 1920×1080, 30 fps, 6.000 s, 342,562 bytes. Visual: `/tmp/wave12-infographic-final-4.0.png` (animated stat cards, bar chart, segmented donut, legend, source line). Local clip: `/tmp/wave12-infographic-final.mp4`.

The template smoke suite (`scripts/studio/smoke-browser.mts`) additionally reports **118/118 browser checks** across all 8 templates (stick figure, kinetic typography, infographic, whiteboard, 2D character, SVG+Canvas, Three.js, cinematic): ready with zero page/runtime errors, pixels at 0/35%/end, pixel-identical repeated seeks, GSAP seeking, CSS-animation seeking (74 animations at exact `seconds*1000`), React `createRoot`+`flushSync`, WebGL and forced-WebGL-fallback, preview rAF, 3 s/12 s durations and 1280×720. Evidence: `/tmp/studio-smoke/report.json` and PNGs; the renderer-only check used a real WebGL2 context on SwiftShader (`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)`).

### B. AI-generated scene, Interactive Studio edit, and hand-back

- **AI Browser Agent autopilot** (generate → inspect → repair loop → render): project `3e6d3536-e3a3-473c-a5c8-aaa428a4d4a4` ("The Tide Can Turn"), agent run `9628e0cb-bb31-471f-94d1-5b131c0fe01a`, version 1 `946aa125-bd21-4b01-aa37-69cb86361e86` (AI draft, 0 repairs, 1 inspection passed): non-blank frame at 35%, mean luma 59.05/12.86, no page/runtime errors, 35 DOM elements, 0 canvases; rendered clip `41568d4c-eaf8-4638-b698-19fde06f566e` (1920×1080, 30 fps, 6.000 s, 293,772 bytes). The agent wrote HTML/CSS/JS for an ocean-plastic infographic (11M tonnes, 80% from land, 1% on surface, count-up stats, blobs, headline/closing) and returned a report with notes/limitations; the 4.0 s frame (`/tmp/wave12-ai-4.0.png`) shows the finished three-stat layout, and preview PNG is `/tmp/wave12-ai-preview.png`.
- **Opened/edited in Interactive Studio**: real production build served on `http://127.0.0.1:3210`; logged in as the workspace member, opened `/studio/browser` and `/studio/browser/3e6d3536-...?...`; the editor rendered the project, version history, live sandboxed preview, browser screenshot/diagnostics, agent reports, and edit/AI/handoff controls (`/tmp/wave12-studio-list2.png`, `/tmp/wave12-studio-editor-after.png`). Through the UI, the project was switched from manual to AI control ("AI control enabled."), then `Capture screenshot` ran a real `studio_preview` job and reported "Preview captured: non-blank, no runtime errors (mean luma 59.1, stddev 12.9)". Earlier, a manual edit created **version 2 `39d45c61-85bc-408f-b408-c4d0db97c517`** (source `manual`, label "Manual edit: stronger closing line") changing `Small changes, cleaner seas.` → `Act now — cleaner seas start with us.`; its inspection passed with the new DOM text. Live preview iframe is scaled to its container so the 1920×1080 scene is shown in full (verified in the screenshot).
- **Hand completed scene back to Autopilot**: handoff of project `3e6d3536-…` / version 2 `39d45c61-…` created production run **`8ddb36a6-8ea5-45f5-a725-e87f0ee9c43a`** (production project `a8dbdc97-8a9b-4c0a-9e97-a5a24f04d66a`). The AI Director planned a 2-scene, 12 s storyboard ("Animated Infographic Intro" + "Closing Visual with Takeaway"), narration, and images; `startProduction` pinned scene 0 to `browser.studio` with the saved version and `sceneIndexes: [0]`.
  - Stages: creative_brief, script, storyboard, editing, assets (2 images), narration, **scene_production `browser.studio` succeeded** with browser job `002bde2c-c7f0-4a01-892a-3fa07c408fc5` (165 frames / 5.5 s, 1920×1080, 30 fps), mixed render `2ec7de21-5a98-436b-bb40-92c38b6805ad` succeeded, QA passed, delivery succeeded.
  - Final state: **`awaiting_review`** (no auto-publish). QA **19/19 checks passed**, including `scene_clips` ("1 browser scene clip(s) validated…"), `mixed_assembly` ("1 scene clip(s) for 1 browser-rendered scene(s)"), `narration` ("2/2 narrated scene(s) placed"), audio/subtitle streams, and target duration ("11.5s rendered vs 12s target ±2s, deviation −0.5s accepted"; fixed timeline, no retiming).
  - Final MP4 `687e1f2e-6a72-4758-ab2d-bc9ad07de2d4/2ec7de21-5a98-436b-bb40-92c38b6805ad.mp4`: **1,328,724 bytes, 11.500 s**, h264 1920×1080, AAC stereo, `mov_text` subtitles; audio mean −25.6 dB / max −5.9 dB; captions extracted ("Every year, 11 million tonnes of plastic enter our oceans."). The 4.6 s frame `/tmp/wave12-handoff-4.6.png` shows the **edited closing line** "Act now — cleaner seas start with us." in the browser clip (11 / 80% / 1 stats), proving the handoff rendered the edited version, not the original draft. Local final copy: `/tmp/wave12-handoff-final.mp4`.

### C. AI Director selection and Autopilot orchestration

- Live blueprint planning with the real AI Director: blueprint **`32028e3e-f26e-4637-93e0-0f3ca741148f`** ("Small Habits Compound Explainer with Kinetic Typography and Generated Still") selected `browser.studio` (requested), `image.generate`, `audio.narration`; stage plan has `assets` (image.generate), `scene_production` capability **`browser.studio`** with `engine: browser.studio`, `plannedSceneIndexes: [0]`, `reserveSceneForImages: true`, and `render`.
- That blueprint was approved and started as **Autopilot production `b38f5224-0d2d-490b-82e2-e4bd02cf6cb3`** (budget `{maxCostUsd:50, allowUnknownCosts:true}`, tolerance 8 s). The AI Director planned 5 storyboard scenes; assets (5 images via OpenAI fallback), narration and editing succeeded. The `browser.studio` capability then generated fresh projects per scene (capped to 2 of the 4 assigned for a single Autopilot stage; the rest stay on composition/image render, logged as a warning): project `2761fb9d-d4dc-4166-9e07-6b1efffb9fd4` ("One percent better daily", agent inspection passed) and project `d36fbf30-adf1-42e8-90ce-89f098c6215b` ("Habits work like compound interest", inspection passed), rendering 2 validated clips (218 frames total; browser jobs `b1efbbc7-…`, `9d7b74d5-…`, `78eaed17-…`). `scene_production` **succeeded**.
- The run then **correctly failed at the render stage** with `Duration compliance failed with mixed browser scene clips: the composition is 23.667s, target 10s (tolerance ±8s, deviation +13.667s)…` — the LLM narration expanded the 5-scene composition well beyond the 10 s brief; Wave 1's fixed-timeline rule forbids retiming after browser clips are rendered. This is a duration/storyboard-planning failure, not a Browser Studio clip failure; the clips were validated. An automatic re-plan child (`86657f53-…`, without browser.studio) was created and canceled to avoid redundant work. The first attempt of this run also exposed a real persistence bug: an AI scene contained a NUL/lone surrogate that PostgreSQL jsonb rejected (`unsupported Unicode escape sequence`); `sanitizeStudioText`/`sanitizeJsonValue` now strip NUL and replace lone surrogates before every Browser Studio DB write, with regression tests (`types.test.ts`), and after retry both AI scenes generated/inspected/rendered successfully before the duration guard.
- The delivered run `8ddb36a6-…` combines the **hand-off** path (saved AI-generated edited scene) with AI Director narration/storyboard/images and the existing mixed FFmpeg pipeline, and ends `awaiting_review`.

### D. Permissions and reliability evidence

- RLS check via the public anon key: `browser_studio_projects`, `browser_studio_versions`, `browser_studio_agent_runs` return `permission denied for table ...` for anonymous reads and inserts; the signed-in workspace member reads 6 projects / 8 versions / 2 agent runs (at check time, plus the later runs above). Studio routes are in the protected prefix list; actions require `member`; RLS policies use `private.is_workspace_member`; deletes are admin-only.
- Repair/safety tests: `agent.test.ts` (3) — runtime defect detected from inspection diagnostics → repair version → pass; unsafe external `<script src>` rejected before saving → repaired; exhaustion fails closed with report. `types.test.ts` (2) — NUL/lone-surrogate sanitization. `html.test.ts`/`templates.test.ts` (58) — external URL/script/link/iframe/import rejection, CSP, allowlisted packages, 6 MB input / 9.5 MB output caps, injection escaping, duration/dimension guards, 8 templates. Renderer tests (25) — preview capture at 35%, Canvas2D, real WebGL, broken scene returns diagnostics, blank detection, readiness timeout, worker upload/probe, timeout/cancel; Wave 1 browser tests include network-blocked isolation and frame/ffprobe validation.
- Session recovery: previews can be re-captured (`force`) after failure/timeout; a queued preview from template creation is awaited/resumed by `inspectStudioVersion`; the production worker recovered an interrupted narration stage (`stage.recovered`, retried successfully) and a retried `scene_production` stage after the sanitization fix. Browser pages/contexts and temp dirs are cleaned up in `finally`; failed jobs are marked failed without upload.


## 11. Tests and build

- **Web app (`@imagineer/web`)**: typecheck 0 errors, ESLint clean, **31 files / 263 tests** (Wave 1 had 27/200; Wave 1.2 adds 19 html-builder + 39 template + 3 agent + 2 sanitization + existing suites), production Next build passes and includes `/studio/browser` and `/studio/browser/[projectId]`.
- **`@imagineer/production`**: typecheck 0, lint clean, **11 files / 77 tests** (new live resolver test: `browser.studio` allocation + stage validation).
- **`@imagineer/browser-renderer`**: typecheck 0, lint clean, **3 files / 25 tests** (probe 2, preview 15, studio-preview worker 8).
- **`@imagineer/render-worker`**: typecheck 0, lint clean, **5 files / 32 tests** (unchanged; mixed assembly still green).
- `scripts/studio/smoke-browser.mts`: **118/118** checks (8 templates, frame determinism, GSAP/CSS seeking, React, Three.js/WebGL + fallback, preview, 3 s/12 s, 1280×720).
- Live runtime verification: real template/AI clips rendered; real UI login/open/edit/mode-switch/capture in the production build; real handoff production reached `awaiting_review` with 19/19 QA; retry/repair and duration-guard failure behavior observed; anon/member RLS checks.
- Notes: no browser behavior is claimed from unit tests alone; the three priority examples, the AI-generated scene, the edited scene and the handoff delivery were visually inspected from rendered frames. The autopilot-only production run failed at the duration guard (documented above) and is not counted as a delivered run.


## 12. Deployment, compute and costs

- **Browser renderer** (existing `services/browser-renderer`): must run with the updated worker (studio_preview + WebGL flags). Node ≥22.19, FFmpeg/ffprobe, Chromium/headless shell (`CHROMIUM_PATH`, `HYPERFRAMES_BROWSER_PATH` for HyperFrames), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`; run from `services/browser-renderer`; set `POLL_INTERVAL_MS`, `WORKER_ID`, `RENDER_TIMEOUT_MS`. WebGL/Three.js adds CPU cost (SwiftShader software rendering); test on the target host before relying on 3D at scale. Use a container/VM, not Cloudflare Workers/serverless. HyperFrames low-disk preflight (5 GB) still applies to HyperFrames jobs.
- **Web app + production worker**: set `BROWSER_RENDER_ENABLED=true`; the Existing `services/render-worker` is required for production output (mixed assembly). New env optional: `STUDIO_PREVIEW_TIMEOUT_MS`, `STUDIO_CLIP_TIMEOUT_MS`. Production worker should have `PRODUCTION_WORKER_CAPABILITY_TIMEOUT_MS` large enough for Autopilot generation (LLM + preview inspections + repairs); hand-off rendering (saved project) uses queued browser jobs and short invocations.
- **Database/storage**: migration `20261225000000_browser_studio.sql`; `browser-renders` bucket accepts PNG previews + MP4 clips. HyperFrames 5 GB free-disk requirement still applies to HyperFrames jobs.
- **Costs**: Studio project/version/agent/preview rows and clips are workspace data; browser compute is self-hosted (no per-render API charge in API Hub); agent LLM tokens are metered/recorded through the existing API Hub/production pricing path (unpriced if model price not configured). Worker infrastructure (CPU/RAM/disk/egress) must be budgeted operationally. No external browser-rendering SAAS is used.

## 13. Known limitations and follow-ups

- **AI inspection is single-frame + deterministic heuristics**, not a full visual critic: it captures one deterministic frame at ~35% of the duration plus DOM/runtime/luma/canvas diagnostics. It does not inspect every frame, end-state polish or aesthetic quality, and it does not call a vision model. Example: the AI-generated "Tide Can Turn" infographic passed at 35% while its counters were still `0` in the DOM, then counted up to 11/80/1 by 4 s; the final frames were visually checked by a human/agent. A follow-up should sample multiple timestamps (start/mid/end) and add optional vision review.
- **Autopilot production caps generated scenes at 2 per stage** to bound LLM/latency; additional assigned storyboard scenes remain on the composition/image render (logged warning). A 5-scene browser.studio blueprint therefore rendered the first two scenes with AI and kept three on the base composition; hand-off projects pin explicit scene indexes and are not capped. Generating all assigned scenes would need batched/parallel agent runs and larger capability timeouts.
- **Fixed-timeline duration rule:** like Wave 1, mixed Browser Studio clips are not retimed after rendering. LLM narration can expand a production far past the brief (the 5-scene Autopilot run reached 23.667 s against a 10 s target and failed the render stage); use a suitable tolerance/storyboard length or regenerate narration/scenes before expecting delivery. The auto-replan path may drop Browser Studio when it fails (observed child canceled).
- **Preview/action latency:** browser previews/clips run in the serial browser-renderer queue; interactive `Capture screenshot`/`Render clip` actions wait synchronously (defaults 120 s / 600 s) and can queue behind long clip/papercraft jobs. Production worker capability timeouts must allow LLM + previews + repairs (we used 420 s locally). A job/streaming UI pattern is a follow-up.
- **Three.js/React scope:** Three.js is core-only r160 with allowlisted global `THREE`; React is `React.createElement` + `createRoot`/`flushSync` (no JSX transpiler); WebGL works locally via SwiftShader software rendering (CPU-heavy, slow at 1080p) and the `three-scene` template has a Canvas2D fallback, but arbitrary AI-written Three.js scenes that require WebGL will fail if the target browser lacks it (the agent prompt asks for a fallback). Cinematic live preview can be heavy under software rasterization (wall-clock correct, few rAF ticks at 1080p). No audio inside browser scenes; narration/subtitles come from the composition mix.
- **Controlled environment only:** no external images/fonts/scripts/imports/iframes; scenes must be self-contained body snippets + inline CSS/JS and allowlisted packages. AI/manual code is sanitized for NUL/lone surrogates and rejected for external URLs, but it is still executable browser code isolated by CSP/iframe/browser sandbox; no server-side execution. `browser-renderer` remains single-job-per-process and the local macOS single-process Chromium fallback is validation-only; production needs container isolation and normal Chromium.
- **Persistence/UX:** versions are immutable but there is no diff/merge UI, no per-version download/export button outside clip rendering, no realtime collaborative editing, and no separate cancel for standalone preview/render jobs (only production-run cancellation). Preview screenshots/clips are stored in `browser-renders` and served by signed URLs; deleting a project/version requires admin role and does not garbage-collect older storage objects.
- **Database migration:** `20261225000000_browser_studio.sql` is a one-time migration (the engine constraint drop/add and policy replacements are safe; it is not intended to be re-run wholesale after manual edits). Updated `database.types.ts` manually because Supabase CLI type generation was not run in this environment.
- **Autopilot-only run status:** blueprint `32028e3e-…` selected browser.studio and the capability genuinely generated/inspected/rendered two AI clips, but that run ended `failed` at the duration guard and its auto-replanned child was canceled; the delivered production is the hand-off run `8ddb36a6-…`. The autopilot-generated projects remain saved (`2761fb9d-…`, `d36fbf30-…`) and are openable in Studio.
- **Operational:** no deploy/merge/push; no auto-publish. HyperFrames' 5 GB disk requirement still applies to HyperFrames jobs on the same browser worker; disk headroom was tight locally. No per-workspace CPU/memory/disk quotas are enforced in-process (deployment responsibility).
