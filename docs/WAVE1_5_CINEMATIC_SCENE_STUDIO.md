# Wave 1.5 — Cinematic Scene Studio

**Status:** implemented locally; branch `feat/creative-execution-wave1-4` (continues the Wave 1.4 branch) — see commit hash at the end. No push/merge/deploy/publish.

## What was built

Cinematic Scene Studio is a new rendering mode inside the existing `/cinematic` experience. It turns a **reference image or a text idea** into a short, filmic, real-time **Three.js** scene, previews it live, and renders a deterministic clip on the **existing browser-renderer worker**. A rendered clip can then be sent into the **existing production/Autopilot workflow** for narration, music, subtitles and the FFmpeg final mix.

The page keeps the original **Quick 2D Templates** (Cinematic Studio) untouched under `/cinematic?tab=templates`. The default tab is the new **Cinematic Scene Studio**.

### User workflow

1. Upload an optional reference image (PNG/JPEG/WebP ≤ 6 MB) and/or write a scene idea, choose a template or **Auto — AI chooses**, output orientation (16:9 / 9:16), total duration (4–12 s), shot count (1–4) and initial quality.
2. **Generate cinematic scene** → the existing API Hub vision model analyses the reference (if any), the scene planner writes a validated **structured scene specification**, stores the reference in the asset library, persists the scene and compiled source, and the live 3D preview appears.
3. Tune copy (title/subtitle/kicker), template, orientation, mood, accent colour, lighting/grade, atmosphere, film finish, and per-shot camera preset / intensity / FOV / timing / incoming transition.
4. **Save changes & refresh preview** creates a new immutable version (source/spec/config preserved) and reloads the preview. Older versions and rendered clips remain.
5. **Render clip** at **Preview** (640×360 / 360×640, 24 fps, light effects), **Standard** (1920×1080 / 1080×1920, 30 fps) or **Cinematic** (same 1080p output, 1.5× supersampling, heavier atmosphere/film effects). Rendering saves current edits and queues a `browser_scene` job on the existing worker; the page polls the job, shows progress, then plays the finished MP4.
6. **Send to production** (only when the current version has a finished clip) reuses the existing **Browser Studio → Autopilot hand-off**: the rendered clip becomes scene 1 of a normal production run; the AI Director plans narration, a second scene, subtitles and the final mix. The hand-off now enables the existing **procedural music bed** (`includeMusic: true`), follows the clip's orientation (`16:9` or `9:16`), and reuses the existing FFmpeg/mixed-assembly render. The result remains `AWAITING_REVIEW` — never auto-published.

### Templates (reusable 3D environments)

| id | Name | World | Techniques |
|---|---|---|---|
| `cloud-sea` | Silent Harbor | Night station above a cloud sea | Ray-marched cloud slab with light accumulation, moon/star sky, station geometry, engine beams, additive glow billboards, drifting particles |
| `golden-plains` | Golden Frontier | Golden-hour ridges and a distant tower | Gradient sun sky with cirrus, layered fbm ridge backdrops, displaced terrain mesh, weathered tower with halo ring, dust particles |
| `neon-horizon` | Neon Horizon | Dusk skyline with a glowing portal | Procedural skyline boxes with lit-window shader, wet grid avenue, glowing avenue strips, portal ring + halo, particles |
| `aurora-peaks` | Aurora Ridgeline | Aurora over snow ridges and a lake | Aurora ribbon sky shader, layered ridge silhouettes, reflective ripple lake, floating beacon crystal, snow motes |

All four are **local procedural worlds** built inside the browser page; no CDN, texture, model or network fetch is needed. The shared film finish adds bloom/halation, animated grain, vignette, colour grade, saturation, chromatic aberration and screen-space **god rays** from the projected sun/moon, tinted by the accent colour. The cloud-sea template uses a real single-slab ray-march for the cloud layer; the other worlds use procedural atmospheric shaders (sky clouds, ridges, haze, aurora).

### Camera system

- Validated camera presets: `push-in`, `pull-back`, `orbit`, `crane-up`, `crane-down`, `track-left`, `track-right`, `drone-forward`, `tilt-up`, `static`; each has a `cameraIntensity` (0.4–1.6) and optional FOV (24–65).
- Optional **keyframes** per shot (`{at, position, lookAt, fov?}`, 2–5 keys, start at 0, end at 1) replace the preset for precision; validated by the spec schema and interpolated deterministically. The AI may propose keyframes; the editor shows when a shot uses a custom path and can switch back to a preset.
- Multi-shot sequences use explicit shot durations, fade-through-black or hard-cut incoming transitions, an opening fade-in and a closing fade-out. Shot 1 is always an opening fade; the last shot fades out. Total duration is preserved exactly by the compiler and frame count.

### Lighting, atmosphere & film finish controls

`mood` (`signature`, `dawn`, `golden`, `dusk`, `night`, `storm`), `accentColor`, `exposure`, `contrast`, `saturation`, `haze`, `cloudCoverage`, `godRays`, `stars`, `particles`, `bloom`, `grain`, `vignette`.

### Structured specification (not uncontrolled code generation)

`apps/web/src/lib/cinematic-scene/types.ts` defines the Zod-validated `CinematicSceneSpec` stored in each `browser_studio_versions.data` row. AI output is **never** accepted as raw HTML/JS: the vision model returns a `ReferenceAnalysis`; the planner returns a structured plan with defaults and optional keyframes; the service normalises shot count/durations and validates the final spec before compiling. The compiled Three.js source is fixed, reviewed code in `runtime-source.ts` + `three-source.ts` (a static, versioned engine), parameterised by the spec.

## Architecture & reuse

| Existing Imagineer component | How it is reused |
|---|---|
| `/cinematic` page | Now has two modes: Cinematic Scene Studio (default) and the unchanged Quick 2D Templates. |
| API Hub | `completeChat` + existing vision-model selection (`selectVisionModel` from the QA vision helper) for reference analysis; `completeStructured` for scene planning. No new provider or subscription. Usage (provider/model/tokens/cost) is recorded by the existing accounting path and summarised in project metadata. |
| Skills Registry | A built-in technique skill **“Cinematic Scene Studio Direction”** is seeded by `supabase/migrations/20261227000000_cinematic_scene_skill.sql`; the planner reads its guidance from the existing `skills` table and falls back to embedded guidance if the seed is missing. |
| Browser Studio HTML builder + runtime | The generated scene is compiled with `buildBrowserStudioHtml`, so it inherits the locked CSP, vendored **Three.js 0.160.0** (already pinned in `vendor/three-runtime.ts`), the deterministic `imagineer:frame` protocol, the 9.5 MB/10 MB HTML limits and self-contained-resource validation. |
| Persistence | **No new tables.** `browser_studio_projects` (`kind = 'cinematic-scene'`) holds name/brief/template/reference metadata/generation provenance; `browser_studio_versions` holds the spec in `data`, the editable Three.js source in `files`, and clip status/job/storage in `render_job_id`/`clip_*`; `browser_render_jobs` holds jobs; the clip lives in `browser-renders`; the reference image lives in `assets` via the existing `uploadImageAsset` path. |
| Browser renderer + worker | `createBrowserRenderJob(..., engine: "browser_scene")` with the compiled self-contained HTML. Existing browser worker claims, renders deterministically (Playwright Chromium, network blocked, `imagineer:frame` → `STUDIO.onFrame`) and uploads the MP4. No new engine value, queue or worker. |
| FFmpeg/render worker + Video Core | The browser worker already encodes H.264. For standalone clips the MP4 is final; for production, the existing Browser Studio hand-off reuses the production mixed assembly. |
| Production orchestration | `sendCinematicSceneToProduction` calls the existing `handoffStudioProjectToProduction` (inspect skipped because the clip was already rendered and probed). The production run plans narration, second scene, music and subtitles and renders the final mixed MP4. |
| Asset management | Reference image goes through `uploadImageAsset` (format sniffing, metadata stripping, integrity, asset row) and is signed for display. |
| Auth/tenancy | Server actions re-check viewer, workspace and member role; DB/storage access runs under the member session (Browser Studio RLS + job RLS), never a service-role client. |

### Extensible capability interface

`apps/web/src/lib/cinematic-scene/engine.ts` defines `CinematicSceneEngine` (`id`, `label`, `description`, `version`, `templates`, `compile(spec, {preview, quality})`) plus a registry (`registerCinematicSceneEngine`, `getCinematicSceneEngine`, `listCinematicSceneEngines`, `compileCinematicScene`). The studio UI, planner, persistence, render queue and hand-off depend only on the spec + this interface — a future Three.js engine or cinematic skill can be registered without changing the application. `DEFAULT_CINEMATIC_ENGINE_ID` is `three-cinematic`.

### Rendering protocol

- Compiled within the Browser Studio system: CSP `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; …; connect-src 'none'`; no external URLs; `window.THREE` is the vendored runtime; `window.__STUDIO_SPEC__.data` carries the validated spec.
- Live preview: the iframe document is fetched from the preview route and rendered via `srcDoc` (the app shell sends `X-Frame-Options: DENY`, so the preview is not framed by URL); the same browser runtime runs the rAF preview loop. Final renders compile the same source in deterministic mode.
- Determinism: every visual is a pure function of scene time; `STUDIO.onFrame` sets `TIME`, camera, overlay and post uniforms and renders synchronously (no wall-clock randomness; PRNG seeded; particles/clouds use shader time). Preview mode uses the existing rAF loop; render mode uses the existing `imagineer:frame` events. No audio clock or WebAudio is used, so frames are reproducible.
- Quality: Preview compiles at 640×360/360×640, 24 fps, 6 cloud steps / 8 god-ray taps; Standard at 1920×1080/1080×1920, 30 fps, 9 cloud steps / 14 taps; Cinematic renders 1.5× internally (2880×1620 / 1620×2880) and downsamples to 1080p with 12 cloud steps / 20 taps and more bloom. Canvas is CSS-scaled to the viewport; the worker screenshots the viewport.
- The runtime is a fixed reviewed source file; no user- or model-supplied code runs in the browser page beyond the structured spec.

### Measures against runaway cost

- Hard spec limits: 4–12 s total; 1–4 shots; 2–10 s per shot; 2–5 keyframes; bounded camera/look ranges; 6 MB reference; 1,800-char prompt.
- Quality duration caps (resource guards for the shared software-WebGL CPU worker): **Preview ≤ 12 s**, **Standard ≤ 6 s**, **Cinematic ≤ 4 s**. Attempts over the cap fail before queuing. The browser worker's existing 30-minute hard job timeout remains the final guard. Preview accepts the full 12 s for look development.
- One render at a time per version; an active render blocks duplicate queueing for the same spec. Polling ends on completion/failure; jobs are not retried automatically.
- Only the selected preview iframe runs; it is low-resolution and uses the preview preset. Large source/runtime is never stored in `files` (only the spec + fixed source); the HTML is rebuilt on demand.

## Files

New:
- `apps/web/src/lib/cinematic-scene/types.ts` — spec schema, template/camera/mood/quality catalog, limits, normalisation.
- `apps/web/src/lib/cinematic-scene/three-source.ts` + `runtime-source.ts` — self-contained Three.js cinematic runtime (templates, shaders, camera, post, overlay) and Browser Studio files.
- `apps/web/src/lib/cinematic-scene/engine.ts` — extensible engine interface + registry + compiler/preview builder.
- `apps/web/src/lib/cinematic-scene/ai.ts` — reference analysis via API Hub vision, structured scene planning, skill-guidance loading, generation summary.
- `apps/web/src/lib/cinematic-scene/service.ts` — versioned scenes, render queue/status sync, signed URLs, preview HTML, production hand-off.
- `apps/web/src/app/(app)/cinematic/scene-actions.ts` — server actions (generate, save, render, refresh, send).
- `apps/web/src/app/(app)/cinematic/_components/cinematic-scene-studio.tsx` — studio UI.
- `apps/web/src/app/api/cinematic-scenes/[sceneId]/preview/route.ts` — live preview document.
- `supabase/migrations/20261227000000_cinematic_scene_skill.sql` — data-only Skills Registry seed.
- `docs/WAVE1_5_CINEMATIC_SCENE_STUDIO.md` — this document.

Changed:
- `apps/web/src/app/(app)/cinematic/page.tsx` — two-tab Cinematic Studio; existing quick templates preserved.
- `apps/web/src/app/(app)/projects/_components/render-panel.tsx` + `apps/web/src/app/(app)/renders/page.tsx` — Renders page now has a Storage cleanup tab and inline admin Delete actions (follow-up, see [MEDIA_CLEANUP.md](MEDIA_CLEANUP.md)).
- `apps/web/src/lib/browser-studio/service.ts` — `listStudioProjects` excludes `cinematic-scene` projects from AI Browser Studio (they belong to `/cinematic`; `getStudioProject`/hand-off still work).
- `apps/web/src/lib/production/vision.ts` — exports the existing vision-model selection helper and its type for reuse (no behaviour change).
- `README.md` — Wave 1.5 link.

## Migrations

- **`20261227000000_cinematic_scene_skill.sql`** — data-only seed for the built-in Skills Registry technique “Cinematic Scene Studio Direction”; applied to the local Supabase project. **No schema, table, column, policy or bucket changes.** Scenes reuse the existing Browser Studio tables and `browser-renders`/`assets` buckets.
- **`20261228000000_media_cleanup.sql`** (follow-up) — policy-only migration for deleting old generated media: admin-only DELETE policies on `render_jobs`, `browser_render_jobs` and the `renders` / `browser-renders` storage objects, plus the `render_jobs` DELETE table grant. No tables or columns change. See [MEDIA_CLEANUP.md](MEDIA_CLEANUP.md).

## Adapted from the reference repository

Reference: [`michaelheina/threejs-cinematic-skill-for-agents`](https://github.com/michaelheina/threejs-cinematic-skill-for-agents) at commit `97cabb3a2703d4793ac7ae94aba950fd8318267a` (MIT, © 2026 Michael Heina).

- **Adapted concepts/techniques:** film-lens post chain (exposure/contrast/saturation, bloom/halation, grain, vignette, chromatic aberration), god rays, volumetric cloud sea, golden-hour/atmosphere lighting, layered ridges and hero structures, camera-language rules (changing shot size, opening/closing moves), fade-through-black/music-clock pacing principles, title/end treatment discipline, and the AI-reference art-direction loop translated into structured vision analysis + planning rules.
- **Reusable worlds:** the two reference productions (Last Autumn on Earth, Last Harbor) and their skill references were converted into four parameterised procedural environments above — not copied geometry or shaders; the runtime is original code written for Imagineer’s deterministic browser protocol and vendored Three.js 0.160.0.
- **Not adopted:** WebCodecs / File System Access offline 4K renderer, `webm-muxer`, `ez-tree`, Playwright/`sharp` tooling, external CDN import maps, WebAudio trailer clock, ElevenLabs/Suno example audio, example music/copyright assets. None of those dependencies were installed.
- **Attribution & licence:** the reference repo is MIT; this adaptation keeps the copyright notice/attribution in the skill seed and docs. See `THIRD_PARTY_NOTICES.md`.

## Verification (focused, not exhaustive)

| Check | Result |
|---|---|
| Real reference-image generation through API Hub | Used a 640×360 preview frame of the Silent Harbor world as the reference with a written idea. `selectVisionModel` picked healthy `openai / gpt-4.1-mini`; reference analysis returned environment/subject/lighting/palette/camera/mood and suggested `cloud-sea`; planner returned the structured spec (`Silent Harbor`, 4 s, push-in, look overrides); reference uploaded through `uploadImageAsset` and signed back; project + version persisted under `browser_studio_projects`/`browser_studio_versions`; provider/model/tokens saved. First reference analysis returned too many `titleIdeas`; schema was relaxed and the retry succeeded. |
| Text-only generation through the UI | Playwright (headless Chromium) logged in as a temporary QA member, opened `/cinematic`, filled the idea, picked **Neon Horizon**, 1 shot, 4 s, Preview, clicked **Generate cinematic scene**. The scene **Electric Dusk Portal** was generated, selected and previewed; page reported the success banner and no page errors. |
| Live 3D preview | The studio fetched `/api/cinematic-scenes/<id>/preview?rev=<version>` and rendered it via `srcDoc` in a sandboxed iframe (the app shell sets `X-Frame-Options: DENY`, which blocked direct framing; fetching + `srcDoc` works like the Quick Templates preview). Inside the frame: `__IMAGINEER_READY__ = true`, no runtime error, canvas 640×360, `__STUDIO_SPEC__.preview = true`, title updated after save. |
| Editing / versioning | UI changed the title and clicked **Save changes & refresh preview**: version went 1 → 2, banner confirmed, preview refetched with the new title, clip status reset to not rendered. |
| Render via existing browser worker | UI queued a Preview render for Electric Dusk Portal; polling showed progress and the page reached **Rendered clip ready · preview quality** in ~53 s with a video element and **Send to production** enabled. Service-level preview render for Silent Harbor took ~44 s; a 6 s / 2-shot portrait preview (orbit + crane-up) took ~66 s and its frames were inspected. |
| Standard 1080p production render | Silent Harbor at **1920×1080, 30 fps, 4 s** (120 frames) completed as H.264 in **~578 s (~9.6 min)** and was visually inspected at 1080p (cloud sea, moon, station, engine beams, title/subtitle overlay). This measurement set the Standard ≤ 6 s and Cinematic ≤ 4 s resource caps; the 30-minute browser-worker timeout remains the hard guard. |
| Template previews | All four templates were compiled and rendered at Preview (640×360, 4 s): cloud-sea (~28–40 s), golden-plains, neon-horizon and aurora-peaks; frames were inspected. The cloud-sea volumetric march was tuned after review (rotated fbm, smoother density); all four produce a title-faded cinematic scene. |
| Production hand-off | `sendCinematicSceneToProduction` created real production runs via the existing Browser Studio hand-off for the rendered Silent Harbor version. The run brief showed the correct target (`16:9`, 10 s, two scenes with the cinematic clip as scene 1, narration enabled); after enabling the hand-off's optional music bed, a second run's brief showed `includeMusic: true`. The runs were left at `planning`/immediately canceled and removed after inspection — **a full production render from a cinematic clip was not executed in this pass**; the mixed-assembly/Autopilot path is the already-tested Browser Studio hand-off. Portrait hand-off sets `aspectRatio: "9:16"` (code path; not exercised by a live run). |
| Preserved existing features | `/cinematic?tab=templates` still renders the four Quick 2D templates; Playwright confirmed “Star Warp” is visible. Existing Browser Studio projects list excludes cinematic scenes; existing hand-off and production code paths remain intact. |
| Build & static checks | `@imagineer/web` typecheck (0 errors), ESLint (clean), production build (success); `@imagineer/production` and `@imagineer/browser-renderer` typecheck (0 errors). Full historical test suites were not run (per the task's focused-checks instruction); no new unit tests were added for the runtime/UI. |
| Database | New migration `20261227000000_cinematic_scene_skill.sql` (data-only Skill seed) applied; no schema changes. QA scenes were created under the existing Browser Studio tables; the temporary QA user and its personal workspace, and two canceled QA production runs, were removed. Two sample scenes remain in Jay's Workspace for review: **Silent Harbor** (reference-based, current version has a Standard 1080p clip) and **Electric Dusk Portal** (text-based Neon Horizon, current version has a Preview clip). |
| Cleanup | Browser worker, Next test server and all background jobs used for verification were stopped. No push/merge/deploy. |

## Known limitations

- **CPU render time is the main constraint.** Headless Chromium uses software WebGL on this host. Measured: preview 640×360, 96 frames ≈ 28–40 s; portrait 360×640, 144 frames (2 shots × 6 s) ≈ 66 s; standard 1920×1080, 4 s (120 frames) ≈ 578 s (~9.6 minutes). That is why Standard is capped at 6 s and Cinematic at 4 s on the shared worker. No GPU is required or used; Cinematic supersamples 1.5× and will be slow. Use Preview for iteration.
- **Reference images are not reconstructed as 3D geometry.** The vision model interprets the image into structured analysis and the planner selects one of four procedural worlds with matching mood, palette, copy and camera. It is image-guided scene design, not photogrammetry or arbitrary asset reconstruction.
- **Curated templates only:** four environments; no user-supplied models/GLB/textures, no per-shot environment switching (one world per scene; multi-shot = multiple camera shots and transitions). The runtime is fixed reviewed code; AI writes a validated spec, not arbitrary Three.js code.
- **Keyframes:** supported/validated/interpolated and the planner may propose them; the UI edits presets, intensity and FOV and can clear keyframes, but there is no visual keyframe-path editor yet.
- **No audio in the cinematic clip.** The scene is visual-only. Narration/music/subtitles and the final mixed encode remain in the production workflow via **Send to production** (Browser Studio → Autopilot hand-off), which creates a new production whose scene 1 is this clip. It does not insert into an existing Video Core project timeline (Video Core layers are images/text/shapes; browser clips are composed through the production mixed-assembly path). The hand-off target duration is 2× the clip length clamped to 10–24 s and the Director plans a second scene, so a hand-off is a short production rather than a bare mux of this clip.
- **No AI “regenerate” button for an existing scene.** Edits are versioned and previewed live; a fresh idea/reference generates a new scene. The original brief and reference analysis are preserved in project metadata for future regeneration.
- **Three.js is pinned at 0.160.0** (the already-vendored Browser Studio runtime; MIT), not the reference repo’s r187. The runtime uses only compatible APIs and original shaders; a future engine can pin a newer version behind `CinematicSceneEngine`.
- **Cloud-sea only** uses a ray-marched single cloud slab; the other worlds use shader-based sky/ridge/haze/aurora clouds, not full multi-scattering volumes.
- **Rendering requires the browser-renderer worker.** Live preview works without it (iframe); final clip rendering needs the worker running (and `BROWSER_RENDER_ENABLED=true` for production hand-off). The worker is shared and FIFO.
- **Skills seed:** if the migration is not applied, planning still works via embedded fallback guidance, but the “Cinematic Scene Studio Direction” skill will not appear in the Skill Library.
- **AI usage cost is unpriced in this workspace.** Generation records provider/model/tokens and `costUsd: null` when unpriced; no new paid services or subscriptions were added.
- **Hand-off inspection** is skipped because the current clip was already rendered/probed by the browser worker; edits made after the clip was rendered require a re-render before hand-off (the UI enforces this).

## Branch / commit

- Branch: `feat/creative-execution-wave1-4`
- Implementation commit: `783d733944c2274505933172bf7c3ad3855f734d`
- This branch continues from Wave 1.4 head `f3ee0253dbcd83512d1a310be3a4307733858567`; commits are local only (not pushed/merged/deployed).
