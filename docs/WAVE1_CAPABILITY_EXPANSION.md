> **Wave 1.2 update:** `browser.studio` is now a fifth scene engine/capability (AI Browser Studio) sharing the same browser-renderer queue and mixed-assembly pipeline. See [WAVE1_2_AI_BROWSER_STUDIO.md](WAVE1_2_AI_BROWSER_STUDIO.md).

# Capability Expansion — Wave 1

Status: implemented on branch `feat/capability-expansion-wave1` (based on P2.1 `53842e0c3cf720b4f09f452e09f479ce969d2824`). No deploy, no merge, no push. P0–P2.1 and Comic-Forge are untouched.

Wave 1 integrates four external creative engines as real, callable capabilities in the existing production registry and orchestration:

| Capability id        | Engine                                 | Source / license                               | Render path                                                                             |
| -------------------- | -------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------- |
| `huashu.motion`      | Huashu Art Motion clip grammars        | alchaincyf/huashu-art-motion · MIT (fonts OFL) | Vendored Canvas 2D runtime in isolated Chromium (Playwright)                            |
| `papercraft.scene`   | Papercraft 2D pop-up diorama           | xikhar/papercraft · MIT                        | Vendored paper kit + fixed 2D harness in isolated Chromium                              |
| `lineart.animation`  | Line Art Animation kit                 | JDhruv14/line-art-animation · MIT              | Vendored SVG primitives + gait/motion/daynight in isolated Chromium                     |
| `hyperframes.render` | HyperFrames HTML/CSS/GSAP compositions | heygen-com/hyperframes · Apache-2.0            | Official `hyperframes` npm CLI as an isolated subprocess in the browser-renderer worker |

All four run through the existing `services/browser-renderer` queue/storage boundary (`browser_render_jobs` + `browser-renders` bucket). The existing FFmpeg render worker (composition render) and Video Core composition model were kept; a new **mixed assembly** step in the render worker replaces covered scene slots with validated browser clips while copying the composition render's audio and subtitle streams. No third rendering service was added.

## 1. Architecture

```
AI Director (blueprint / P0 planner)
   → selects huashu.motion / papercraft.scene / lineart.animation / hyperframes.render
   → blueprint resolver / planner builds scene_production stages
editing (Video Core composition) → assets (image.generate) → narration (Voice Engine)
   → scene_production stage(s): capability generates HTML, queues browser_render_jobs,
     polls progress, validates media probes, registers production_assets
   → render (video.render):
        duration check on the fixed timeline
        request_mixed_render_job(composition_id, assembly manifest)
   → render-worker: renders base composition (existing FFmpeg pipeline)
        → validates + downloads browser clips → FFmpeg mixed assembly
        → probes final MP4 → uploads to renders bucket
   → QA (scene_clips + mixed_assembly + all existing checks) → delivery
```

### AI Director selection and scene allocation

- The Wave 1 tools are in the live capability catalogue (available only when `BROWSER_RENDER_ENABLED=true`). Blueprint planning can select one or several; the P0 non-blueprint planner can choose one via the new `sceneEngine` field in its Director JSON.
- The blueprint resolver allocates `scene_production` stages deterministically:
  - engine order = selection order; each stage receives `engineIndex`, `engineCount`, `reserveSceneForImages` (plus `plannedSceneIndexes` for auditing);
  - when `image.generate` is also selected and there are enough scenes, the **last** actual storyboard scene is reserved for a generated still; the other scenes are split contiguously across the selected engines;
  - allocation happens against the actual storyboard scene count at execution time (not the blueprint's estimated `sceneCount`), so a planner returning a different count still produces a valid split.
- Render depends on every `scene_production` stage. Non-blueprint planning places the browser scene stage after editing/assets/narration and before render.
- `validateBlueprint` requires every selected scene engine to have a `scene_production` stage using it, and every `scene_production` stage capability must be a Wave 1 engine.

### Mixed assembly and timeline synchronization

`browser_render_jobs` (migration `20261224000000_wave1_browser_scene_engines.sql`) gained `engine`, `production_run_id`, `production_stage_id`, `progress`, `heartbeat_at`, `media_probe`. `render_jobs` gained `assembly jsonb` and the member-callable RPC `request_mixed_render_job(composition_id, assembly)`.

- Scene clips are rendered at **scene slot lengths** derived from the post-narration composition (`getSceneSlots` partitions at incoming transition starts, so the slots sum exactly to the composition duration). The manifest lists every scene slot; covered scenes carry the browser clip's storage path.
- The render worker validates the manifest, downloads clips, independently probes each clip (resolution/fps/duration/video stream), builds segments from either browser clips or the base composition render, concatenates video with FFmpeg, copies the base render's audio (`-c:a copy`) and subtitle (`-c:s copy`) streams, probes the final MP4, and only then marks the render done. QA additionally checks every browser job/probe and that the render job carries the expected number of assembly clips.
- Because browser clips are rendered against the fixed timeline, **mixed runs do not retime the composition** in the render stage. Duration compliance is evaluated before the render request: a compliant fixed timeline proceeds (any accepted deviation is recorded exactly as in P2.1); a non-compliant fixed timeline fails non-retryably with `duration_noncompliant` rather than silently desynchronising clips. Non-browser runs keep the P2.1 retiming/correction behaviour.

### Browser compute hardening (`services/browser-renderer`)

- Readiness handshake: pages that define `window.__IMAGINEER_READY__` are awaited before frame 0; page errors/console errors and `window.__IMAGINEER_ERROR__` fail the job.
- Deterministic frames: Playwright renders each frame (`window.__IMAGINEER_FRAME__/__SECONDS__` + `imagineer:frame`) then screenshots; HyperFrames composition timelines are rendered by the official CLI.
- Chromium: explicit `CHROMIUM_PATH`; on macOS agent sandboxes a single-process Chromium fallback (`--single-process --disable-gpu-compositing`) is used when a normal launch is refused by Mach bootstrap; production should use normal multi-process Chromium in a container.
- Progress/heartbeat: the worker updates `browser_render_jobs.progress` / `heartbeat_at` (throttled), and the capability reports pending progress through stage output.
- Cancellation: if the linked production run is canceled (or failed), the worker aborts the Playwright render/CLI subprocess and marks the job failed with “Canceled because the production run was canceled.”.
- Timeout/resource limits: scene-core limits (HTML ≤ 10 MB, dimensions, fps, frame count), `RENDER_TIMEOUT_MS` (browser worker) and `WAVE1_SCENE_RENDER_TIMEOUT_MS` (capability poll deadline), HyperFrames `--workers 1 --no-wait --no-browser-gpu`; one browser job at a time per worker process (queue is the concurrency boundary).
- Output validation: capability validates each browser job is `done`, has a storage path and `media_probe` matching plan width/height/fps and expected frame duration; registers the clip as a `production_assets` video row; the render worker re-probes clips and the final output.
- Retry: a failed browser job is requeued once by the capability (new job, same scene) before failing the stage. The render worker retries transient errors as before.
- Audit: stage events (`capability.log`, `Queued/Validated N ...`, failures), `browser_render_jobs` rows with probes, `production_assets` provenance, and QA checks cover each clip.

### HyperFrames evaluation and adapter decision

The repository and npm package were evaluated. HyperFrames is a large monorepo with its own Puppeteer/Playwright-style capture, media extraction, audio mixing and FFmpeg orchestration; `@hyperframes/engine` alone is capture-only, while the official `hyperframes` CLI (pinned `0.10.44`) provides the complete authoring contract (`data-composition-id`, timed `.clip` elements, paused GSAP timelines registered on `window.__timelines`, `data-width/height/fps/duration`).

**Decision:** adopt the official CLI as an isolated subprocess inside the existing browser-renderer worker/queue/storage rather than duplicating a second browser service or shipping a partial reimplementation. The CLI gets a sanitized environment (no Supabase service-role keys), a per-job HOME/TMPDIR, `--workers 1 --no-wait --no-browser-gpu --refuse-outside-files`, telemetry disabled, and its output is ffprobe-validated before acceptance. `hyperframes` is a dependency of `services/browser-renderer` (exact version pinned). The existing custom Playwright frame loop remains for the three Canvas/SVG engines and the existing Explainer/Cinematic templates.

Upstream requirements/pitfalls observed: Node ≥ 22.19, FFmpeg + ffprobe, a Chromium/headless-shell binary (`HYPERFRAMES_BROWSER_PATH`), and **≥ 5 GB free disk** (HyperFrames preflights low disk for temp render files; this blocked our first 1080p run until caches were cleaned). The official CLI runs in Playwright's `chrome-headless-shell` 151 locally (cached shell 1234); production should pre-install the pinned headless shell in the container. Regular system Chrome 158/159 aborts in this macOS agent sandbox when not single-process, which the browser-renderer falls back around and HyperFrames handles itself.

**HyperFrames limitations:** the adapter supports self-contained compositions (no remote assets/network, no external files); we do not exercise nested compositions, media pre-extraction, audio mixing inside the composition, motion blur, or 3D/WebGL. Browser clips are silent; narration/subtitles come from the composition render mix. Progress from the CLI is coarse (0.05 → 0.98).

## 2. Engine contracts

### `huashu.motion`

- **Input:** `sceneIndexes` (or resolver allocation `engineIndex/engineCount/reserveSceneForImages`), optional `grammar` (`t1_3b1b`, `t3_finance_chart`, `y3_whiteboard`, `y5_kinetic_type`), `theme`, `chart` data, `palette` overrides. The capability auto-selects `y5_kinetic_type` for even scenes and `y3_whiteboard` for odd scenes unless overridden; `t3_finance_chart` runs when `chart` data is supplied.
- **Output:** `scene_clips` (browser job id, storage bucket/path, scene id/index, frame window, fps/width/height, media probe, production asset id, `validated: true`).
- **Integration:** selected libraries + grammars + `clip.js` are bundled into a self-contained runtime; `clip.js` grammar loading was patched to use inline grammars (no synchronous XHR/eval), fonts are embedded as data-URI WOFF subsets; an adapter calls `window.renderFrame(seconds)` on each frame event after fonts load.
- **Scope:** 4 of the 8 Huashu clip grammars; the 55-scene "eras" engine, Python tooling, showcase content and Three.js are not integrated. `PuHui-*`/`LXGWWenKai-*` families are mapped to embedded Latin fonts (Poppins/Caveat); CJK text falls back to system fonts. `t3_finance_chart` needs `chart` data to be useful. Clip duration >8s should be split by the planner (Huashu guidance).

### `papercraft.scene`

- **Input:** allocation fields; optional `palette`. Auto scene: title card, sun, layered hills, trees, hero and printed ground, built with the Papercraft 2D kit and fixed pop-up harness.
- **Output:** same scene clip contract.
- **Determinism:** the harness is stepped deterministically per frame (`restart`/`step(1/fps)`); no live pointer/audio input.
- **Scope:** 2D kit only. The 3D harness is deferred: it needs Three.js r187 and WebGL (not present/proven in the browser-renderer; browser worker launches `--disable-gpu`), plus more compute. The 2D harness has no scripted camera or offline audio; it is a pop-up diorama, not the full 3D papercraft film pipeline.

### `lineart.animation`

- **Input:** allocation fields.
- **Output:** same scene clip contract.
- **Scene:** an original ink courier scene built with the kit's `ink` primitives, `gait` walk solver, `motion` helpers and `daynight` palette; deterministic pure function of time per frame, sequential frame driver; title uses system serif fonts (documented cross-machine font caveat).
- **Scope:** no audio, no pointer wind, no full village example; SVG/ink primitives are the real kit code.

### `hyperframes.render`

- **Input:** allocation fields.
- **Output:** same scene clip contract; `engine: "hyperframes"` on the browser job.
- **HTML composition:** `data-composition-id="main"`, `data-start/duration/width/height/fps`, timed `.clip`, inline GSAP 3.15, paused timeline at `window.__timelines["main"]`; rendered by the official CLI.
- **Scope:** self-contained HTML/CSS/GSAP only; see HyperFrames limitations above.

### Common storage/audit

Browser clips live in the existing private `browser-renders` bucket under `<workspace>/<job>.mp4`; final mixed MP4s live in `renders` under `<workspace>/<render job>.mp4`; both are registered in `production_assets` (clips as `video` with provenance; final video unchanged). The browser job row carries engine/run/stage linkage, progress/heartbeat and media probe; the render job carries the assembly manifest.

## 3. Live evidence

### Combined production (two Wave 1 engines + images + narration + composition + FFmpeg)

- Blueprint **`ec1f404e-5f45-4ad8-87eb-0b9ab79cfc0a`** (real AI Director planning): intent asked for a 15 s, exactly-3-scene water-cycle explainer using Huashu kinetic typography for the opening, line-art for the closing, one generated still and voiceover. Selected `huashu.motion`, `lineart.animation`, `image.generate`, `audio.narration`, `motion.2d`; stage plan: editing → assets → narration → `scene_production` (huashu, engineIndex 0/2, reserve image) → `scene_production_2` (lineart, engineIndex 1/2) → render → QA → delivery.
- Run **`e50441be-dba6-4dd5-bbef-0ca873c4c779`** (blueprint approved, budget `{maxCostUsd:100, allowUnknownCosts:true}`, brief tolerance 10 s): final state **`awaiting_review`**; all stages succeeded (assets took attempt 2 after the worker was interrupted mid-image and stage recovery re-ran it; narration 3/3; images 3/3 via OpenAI `gpt-image-2` after Gemini `gemini-3-pro-image` rate-limited; AI Director/planning Anthropic Haiku 4.5; voice ElevenLabs `eleven_multilingual_v2`).
- Scene allocation against the actual 3-scene storyboard: Huashu rendered scene 1 (135 frames / 4.5 s), Line Art rendered scene 2 (142 frames / 4.733 s), scene 3 stayed on the composition render with the generated image (last scene reserved for images).
- Browser jobs: `1e714721-b851-4cda-8e67-ffb1dcf1909e` (browser_scene, done, 1920×1080, 30 fps, 4.5 s, 348,419 bytes) and `d4445e26-9d88-48c2-823e-ed658197a181` (done, 1920×1080, 30 fps, 4.733 s, 244,651 bytes); both probed and validated.
- Mixed render job **`67776152-4c46-4021-96d4-4b77d50d4978`** succeeded with 2 assembly clips; final MP4 `687e1f2e-6a72-4758-ab2d-bc9ad07de2d4/67776152-4c46-4021-96d4-4b77d50d4978.mp4`: **1,937,265 bytes, 16.767 s**, h264 1920×1080 @ 30 fps, AAC stereo, `mov_text` subtitles; mean audio −24.7 dB / max −3.2 dB; temporal duration check: 16.767 s vs 15 s target ±10 s (accepted deviation +1.767 s; fixed timeline, no retiming).
- QA passed all 19 checks, including `scene_clips` (“2 browser scene clip(s) validated…”) and `mixed_assembly` (“Mixed render job carries 2 scene clip(s)…”), images (3 placed; 2 scenes use browser clips), image_assets (3 validated), narration (3/3), audio/subtitle streams, target duration accepted deviation.
- Visual verification frames from the downloaded final MP4: `/tmp/wave1-combined-1.5.png` (Huashu kinetic typography “The Water Cycle”), `/tmp/wave1-combined-6.0.png` (Line Art ink courier “Evaporation: Water Rises”), `/tmp/wave1-combined-12.0.png` (generated water-cycle illustration scene with burned captions). Local final copy: `/tmp/wave1-combined-final.mp4`.
- Note: an earlier 12 s plan (`016d2924-…`) had longer narration that expanded the composition to ~44.9 s and was canceled before delivery; the final run used a 15 s brief with tighter narration. That cancellation was also used to verify browser job cancellation: browser jobs on the canceled run were aborted with `Canceled because the production run was canceled.` (several duplicate early jobs were caused by a polling bug with `startFrame === 0`; fixed and covered by the final run).

### HyperFrames production

- Blueprint **`f49153d4-6e75-4357-97c7-ac55c86445f9`** selected `hyperframes.render`, `image.generate`, `audio.narration`.
- Run **`a7cc2f31-e801-4497-860c-a8ec4bf799c2`**: final state **`awaiting_review`**; all stages succeeded; HyperFrames browser job `6ed8d775-7abd-46a0-af8b-8fdcd3d1d23b` (engine `hyperframes`, done, 1920×1080, 30 fps, 4.833 s, 471,343 bytes) rendered the opening scene through the official CLI; the closing scene used the generated still. Mixed render job `a02ecd37-e5f6-413f-a0be-ec21d7e7a96f` succeeded; final MP4 `687e1f2e-6a72-4758-ab2d-bc9ad07de2d4/a02ecd37-e5f6-413f-a0be-ec21d7e7a96f.mp4`: **1,075,295 bytes, 11.233 s**, h264 1920×1080, AAC stereo, `mov_text`; QA passed including `scene_clips` and `mixed_assembly`. Frame: `/tmp/wave1-hyperframes-scene.png` (“Sleep Recharges Your Brain” GSAP title composition). Local final copy: `/tmp/wave1-hyperframes-final.mp4`.
- The first attempt (`876a017d-…`) failed because HyperFrames requires ≥5 GB free disk; the capability requeued once and then failed. The automatic re-plan created child `bd3a5bc4-…` with replacement `huashu.motion`, which completed `awaiting_review` (auto-replan/fallback path). After freeing disk, the new run above completed with `hyperframes.render`.
- HyperFrames evaluation also included isolated CLI tests at 320×200/640×360 and a direct 640×360/3 s composition render (exit 0, H.264, 30 frames) before wiring.

### Papercraft production

- Blueprint **`5ba2145a-ae1b-4c22-a1f0-ddc329aff197`** selected `papercraft.scene`, `image.generate`, `audio.narration`.
- Run **`564a81ea-f4dc-4565-b270-eb5974775024`** (blueprint reused from `5ba2145a-…`; budget `{maxCostUsd:100, allowUnknownCosts:true}`, tolerance 8 s): final state **`awaiting_review`**; all stages succeeded. Papercraft browser job `10413eb2-2c3b-4942-bba1-3079947ebf68` rendered the opening scene: 1920×1080, 30 fps, 4.5 s / 135 frames, 359,288 bytes (validated `media_probe`); the closing scene used the generated still (2/2 images generated via OpenAI `gpt-image-2` after Gemini `gemini-3-pro-image` rate-limited; narration updated from ElevenLabs; voice/model as above). Mixed render job `b10291f8-0d53-4037-8032-f5bf7212a44b` succeeded with 1 assembly clip; final MP4 `687e1f2e-6a72-4758-ab2d-bc9ad07de2d4/b10291f8-0d53-4037-8032-f5bf7212a44b.mp4`: **1,474,630 bytes, 9.867 s**, h264 1920×1080, AAC stereo, `mov_text`; QA passed all checks including `scene_clips` and `mixed_assembly`; duration check 9.867 s vs 10 s target ±8 s (accepted deviation −0.133 s). Frame: `/tmp/wave1-papercraft-scene2.png` (“The Seed Begins” pop-up card); local final copy: `/tmp/wave1-papercraft-final2.mp4`.
- A first Papercraft run (`a0c38362-17b2-4a6c-ae5e-e448bfe56216`) exposed a bug: the print canvas is y-up, so the title card lettering rendered upside down. The scene adapter now flips glyphs around their baseline before printing and fits title size to the card; the corrected run above is the acceptance evidence. The first run remains in the database as a historical run, not as acceptance evidence.

### AI Director selection per capability

- `huashu.motion`: blueprint `ec1f404e-…` (combined) requested and selected; stage capability `huashu.motion`.
- `lineart.animation`: blueprint `ec1f404e-…` requested and selected; stage capability `lineart.animation`.
- `hyperframes.render`: blueprint `f49153d4-…` requested and selected; stage capability `hyperframes.render`.
- `papercraft.scene`: blueprint `5ba2145a-…` requested and selected; stage capability `papercraft.scene`.
- The non-blueprint planner also exposes `sceneEngine` selection; covered by code/tests and available in the catalogue when the browser worker is enabled.

## 4. Tests, typecheck, lint, build

- `@imagineer/production`: typecheck 0, lint clean, **11 files / 76 tests** (new resolver tests for scene-engine split, stage dependency and validation; prior 74).
- `@imagineer/web`: typecheck 0, lint clean, **27 files / 200 tests** (new `scene-timeline.test.ts` and `creative-engines/html.test.ts`; prior 25/190).
- `@imagineer/render-worker`: typecheck 0, lint clean, **5 files / 32 tests** (new `mixed-assembly.test.ts`; prior 4/28).
- `@imagineer/browser-renderer`: typecheck 0, lint clean, **1 file / 2 tests** (new `probe.test.ts`); ESLint config added because the service had none.
- `pnpm --filter @imagineer/web build` passes; `node scripts/wave1/build-vendors.mjs` rebuilds all vendored runtime strings.
- No browser/engine behavior is counted as passing without a real render or live DB/worker evidence; unit tests cover pure allocation, manifest validation, HTML contracts and resolver validation.

## 5. Compute, deployment and costs

- **Browser renderer worker** (`services/browser-renderer`, existing service, now wired): Linux container/VM with Node ≥ 22.19 (26 tested), FFmpeg + ffprobe, Chromium/`chrome-headless-shell`, Playwright dependencies and `hyperframes` pinned dependency. Run from `services/browser-renderer` with `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `CHROMIUM_PATH`, `FFMPEG_PATH`, `FFPROBE_PATH`, `HYPERFRAMES_BROWSER_PATH` (and optionally `HYPERFRAMES_BIN`, `HYPERFRAMES_FFMPEG_PATH`, `HYPERFRAMES_FFPROBE_PATH`). Use normal multi-process Chromium in containers; the single-process fallback exists for local macOS agent sandboxes. Do not run inside Cloudflare Workers or unsuitable serverless functions; browser capture/FFmpeg needs CPU, memory and disk. Recommend ≥4 vCPU / ≥8 GB RAM per worker for 1080p and a render volume with multi-GB free space (HyperFrames enforces 5 GB free). HyperFrames frames at 1080p are CPU-heavy; keep `--workers 1` initially. Browser worker processes one job at a time; scale horizontally with multiple workers.
- **Render worker** (`services/render-worker`, existing): unchanged FFmpeg composition pipeline plus mixed assembly; needs FFmpeg + ffprobe and the new migration. It downloads clips from `browser-renders` with the service role (workspace path checked).
- **Web app / production worker**: set `BROWSER_RENDER_ENABLED=true` when the browser worker and render worker are deployed; otherwise the four capabilities report unavailable (no silent fallback). `PRODUCTION_WORKER_STALE_STAGE_MS` should exceed the longest expected scene render (we used 300 s for tests; set according to clip length); `WAVE1_SCENE_RENDER_TIMEOUT_MS` (default 15 min) bounds capability polling. `CHROMIUM_PATH` is for the browser worker, not the Next.js process.
- **Storage**: `browser-renders` (existing private bucket) and `renders` (existing). Migration `20261224000000_wave1_browser_scene_engines.sql` was applied and recorded in migration history; migration history was aligned before applying.
- **Costs**: the Wave 1 engines are self-hosted browser compute; the catalogue marks them `free`/self-hosted and their budget estimate is `{costUsd: 0}`. Infrastructure cost (CPU/RAM/disk/egress) is not metered by API Hub and must be budgeted operationally. LLM/image/voice provider costs continue to be recorded as unpriced (`costUsd: null`) under the existing API Hub pricing rules; no prices were fabricated. HyperFrames/GSAP themselves are free/open-source (Apache-2.0 / GSAP standard license).
- **Observed local timings** (1920×1080, 30 fps, macOS, single-process headless shell; measured from browser/render job rows):
  - Huashu 4.5 s (135 frames): browser job 20.6 s.
  - Line Art 4.733 s (142 frames): browser job 29.9 s.
  - HyperFrames 4.833 s: browser job 21.3 s (CLI subprocess + Chromium + encode).
  - Papercraft 4.5 s (135 frames): browser job **333.4 s (5.6 min)** — the 2D harness is by far the heaviest engine at 1080p; plan papercraft scenes sparingly, lower fps or add worker CPU/optimisation before relying on it at scale.
  - Render worker base composition + mixed assembly: 138.4 s for the 16.767 s combined output, 127.8 s for the 11.233 s HyperFrames output, 81.4 s for the 9.867 s Papercraft output.
    These are local/agent-sandbox measurements, not production SLAs.

## 6. Known limitations and follow-ups

- Huashu integration covers 4 selected clip grammars, not the 8-grammar set or 55 eras; fonts are Latin-mapped subsets (OFL) and CJK falls back to system fonts; no images/frames inside clips; no alpha/ProRes.
- Papercraft is the 2D canvas harness only; the 3D pop-up harness (Three.js/WebGL, scripted camera, audio) is not integrated; 2D scenes are static-world + walking hero, no audio. It is also very slow at 1080p (≈333 s for a 4.5 s clip locally); performance work/lower-cost settings are a follow-up before production-scale use.
- Line Art uses an original walker/courier scene; system serif fonts for title; no pointer wind; no full village scene.
- HyperFrames: self-contained HTML/CSS/GSAP single-file compositions only; no nested compositions, remote assets, media/video/audio extraction, motion blur or 3D; progress is coarse; low-disk preflight (5 GB) needs operational headroom; CLI 0.10.44 vs repo 0.10.45 drift should be regression-tested on upgrade.
- Mixed runs use a fixed timeline: retiming duration correction is not applied after browser clips are rendered. If narration/image-driven timing drifts outside the configured tolerance, the render stage fails explicitly instead of desynchronising; tolerance must be set appropriately before planning (the combined run accepted a +1.767 s deviation on a 15 s target with a 10 s tolerance). Scene clips are cut at incoming transition boundaries (hard cut between browser clip and adjacent segment); transitions between two browser clips are not crossfaded.
- Image generation still creates stills for every storyboard scene even when browser engines cover those scenes; only the reserved last scene's still is visible in a mixed run. This is wasteful and a follow-up should scope image generation to uncovered scenes.
- Browser worker queue is serial per process; no per-workspace browser quota/cgroup enforcement beyond scene-core limits and the worker timeout; cancellation is driven by the production run status, not a direct standalone browser-job cancel API.
- The browser worker's macOS single-process fallback and `--no-sandbox` flags are for local validation; production must rely on container-level isolation and normal Chromium process isolation.
- The local macOS host had very low free disk; HyperFrames was validated only after deleting npm cache and old download caches (outside the repo), and after that the 1080p run passed. Production must provision disk headroom.
- No deployment, merge or push was performed. No Comic-Forge changes.
