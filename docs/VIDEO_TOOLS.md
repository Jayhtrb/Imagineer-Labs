# Video Tools & Guides

**In-app page:** `/video-tools` (sidebar → **Video Tools**). It probes the host live and renders the same instructions, statuses and code recipes in the product.

This page answers two questions: which video-creation tools are installed and wired into Imagineer, and how do you use each one (or the built-in paths) to make a video.

## Status — the nine tools

| Tool                       | Installed?                                 | Wired into the app?                                                      | How it is used                                                                                                                                                                                                                                              | Status                      |
| -------------------------- | ------------------------------------------ | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| **Three.js** 0.160.0       | Yes (vendored, MIT)                        | **Yes**                                                                  | Browser Studio package `three` → `window.THREE`; also powers Cinematic Scene Studio's four 3D worlds, camera presets/keyframes, shaders and film finish                                                                                                     | Ready                       |
| **GSAP** 3.15.0            | Yes (vendored, GreenSock standard license) | **Yes**                                                                  | Browser Studio package `gsap` → `window.gsap`; runtime seeks paused `window.__timelines` every frame                                                                                                                                                        | Ready                       |
| **PixiJS** 7.4.3           | Yes (vendored, MIT) — **new**              | **Yes** — newly wired                                                    | Browser Studio package `pixi` → `window.PIXI`; WebGL 2D scene graph rendered inside `STUDIO.onFrame`                                                                                                                                                        | Ready                       |
| **Anime.js** 5.1.0         | Yes (vendored, MIT) — **new**              | **Yes** — newly wired                                                    | Browser Studio package `anime` → `window.anime`; paused timelines seeked inside `STUDIO.onFrame`                                                                                                                                                            | Ready                       |
| **FFmpeg** (host: 9.0.2)   | Yes on this host                           | **Yes**                                                                  | `render-worker` (composition + production final/mixed assembly), `browser-renderer` (frame sequence → H.264 MP4), `video-renderer` (SVG/resvg → ffmpeg), probing/keyframes                                                                                  | Ready                       |
| **Playwright** 1.49.0      | Yes (+ Chromium headless shell)            | **Yes**                                                                  | `browser-renderer` loads self-contained scenes, dispatches `imagineer:frame`, screenshots frames, runs inspections — AI Browser Studio, Cinematic Studio, Cinematic Scene Studio, HyperFrames scenes, production browser clips                              | Ready                       |
| **Blender** (host: 4.5.17) | Yes on this machine                        | **Not embedded**; available through the existing **MCP Connectors** path | Register a stdio MCP server (`blender-mcp`) that talks to the BlenderMCP add-on on the worker host; call tools, save rendered images to the Asset Library                                                                                                   | Installed · connector setup |
| **Remotion**               | No                                         | **No** — deliberate                                                      | React video framework. Needs a paid company licence for larger commercial use; adding it would duplicate the existing Node/Chromium→FFmpeg pipelines. Use standalone only, or build a deliberate engine-seam worker                                         | Not integrated              |
| **Motion Canvas**          | No                                         | **No** — deliberate                                                      | TypeScript/browser animation with a Vite dev server editor, no Node renderer; `@motion-canvas/ffmpeg` is GPLv3. Registered as unavailable in `packages/video-renderer/src/engines.ts`; the repo's evaluation rejected wiring it into the FFmpeg-only worker | Not integrated              |

“Ready” = detected/installed on the app host **and** wired into render paths. In a split deployment, FFmpeg/Playwright/Chromium must be installed on the browser-render/render worker hosts; the web host only needs them for live probes here. The in-app page labels host detection vs. wiring so the status is never misleading.

## What changed in this update

- **PixiJS 7.4.3** and **Anime.js 5.1.0** are now first-class Browser Studio packages:
  - Vendored browser builds under `vendor/studio/pixi/` and `vendor/studio/anime/` (with licences + package metadata). No npm dependency was added to any workspace; no CDN/network request is made at runtime.
  - `scripts/studio/build-runtimes.mjs` generates `apps/web/src/lib/browser-studio/vendor/pixi-runtime.ts` (`PIXI_RUNTIME_JS`) and `anime-runtime.ts` (`ANIME_RUNTIME_JS`).
  - `html.ts` allowlist/type/injection: `StudioPackage = "gsap" | "three" | "react" | "pixi" | "anime"`, injected in canonical order after the Studio runtime and before user code.
  - AI Browser Studio agent: package schema accepts all five; prompts include exact PixiJS/Anime.js usage contracts and fallback/seek rules; repair/update flows preserve the expanded allowlist.
  - **Manual package selector** in the AI Browser Studio editor (checkboxes for `gsap`, `three`, `react`, `pixi`, `anime`) and `packages` passed through the manual-save server action → `saveManualStudioVersion` → `createStudioVersion`. Previously packages were only chosen by the AI/templates.
  - Server-side package whitelist in `browser-studio/service.ts` accepts the new packages.
- **Video Tools & Guides page** (`/video-tools`) + nav item, with live install/wiring probes, instructions, code recipes, setup runbook and links to every video-creation surface.
- **Verification:** 64 Browser Studio unit tests pass (including new builder tests for PixiJS/Anime.js injection and the expanded allowlist); both new runtimes were exercised in real headless Chromium through the real `buildBrowserStudioHtml` document + `imagineer:frame` protocol (see below). Typecheck, lint and production build were run for `@imagineer/web`.

## How to create videos — pick a path

| Goal                                                                                        | Path                                                | Steps                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Filmic 3D scene from a reference image or idea, 16:9 or 9:16, final clip                    | **Cinematic Studio** (`/cinematic`)                 | Upload a reference or write an idea → choose Auto/template, orientation, duration, shots, quality → Generate → tune camera/look/shots → Render clip → Send to production if you want narration/music/subtitles/final mix                  |
| Custom animated motion with code/HTML (Three.js, GSAP, PixiJS, Anime.js, React, Canvas/SVG) | **AI Browser Studio** (`/studio/browser`)           | New project or template → ask the AI agent, or edit HTML/CSS/JS and tick the packages you use → Save as new version → Preview → Render clip                                                                                               |
| Fast 2D cinematic titles/motion                                                             | **Quick 2D Templates** (`/cinematic?tab=templates`) | Pick the quick template tab, fill copy, render on the browser worker                                                                                                                                                                      |
| Social reel from a prompt                                                                   | **Quick Reel** (`/quick-reel`)                      | Prompt + platform + duration → AI Director builds and renders the reel                                                                                                                                                                    |
| Full narrated/scored production with review                                                 | **Productions / Autopilot** (`/productions`)        | Brief + channel profile → plan → scene assets → browser scenes → mixed assembly → final render                                                                                                                                            |
| Timeline-level 2D composition                                                               | **Projects / Video Core** (`/projects`)             | Edit in Creative or Code Mode, or use the Director → Render MP4                                                                                                                                                                           |
| 3D modelling, stills, frame sequences                                                       | **Blender + Connectors**                            | Start Blender with the BlenderMCP add-on; add stdio MCP server `uvx blender-mcp`; discover/call tools; save rendered PNGs to Assets; use those stills in a composition/reel or production. No direct MP4/GLB layer rendering in Imagineer |
| Licensed React video outside the app                                                        | **Remotion** (standalone)                           | Create a Remotion project, render externally. Not connected to Imagineer's timeline/storage                                                                                                                                               |
| TypeScript animation with browser editor                                                    | **Motion Canvas** (standalone)                      | Official template + Vite editor; export from the editor; GPLv3 exporter. Not connected to Imagineer                                                                                                                                       |

For frames, the browser worker renders deterministic browser scenes; for compositions/productions, frames come from the native React/SVG/resvg renderer. Both finish through FFmpeg.

## Using browser packages in AI Browser Studio

Every package is inlined into one self-contained HTML document (locked CSP, no network) and runs inside an isolated Chromium. The contract is always the same: **all visuals must be a pure function of `(seconds, progress)` inside `STUDIO.onFrame`** (or of a paused timeline the runtime seeks). No timers, `Date.now`, `Math.random` for motion, external URLs, imports or iframes.

### Three.js (`packages: ["three"]`)

`window.THREE` is Three.js 0.160.0. Create one `WebGLRenderer` on a canvas of `STUDIO.width × STUDIO.height`, build procedural geometry, and call `renderer.render(scene, camera)` inside `onFrame`. Keep geometry counts modest; WebGL in headless Chromium is software (SwiftShader) and slow at 1080p. Fall back to Canvas2D/SVG if WebGL is missing.

### GSAP (`packages: ["gsap"]`)

`window.gsap` is GSAP 3.15.0. Create paused timelines, register them on `window.__timelines` (e.g. `window.__timelines.main = tl`), and set the t=0 state explicitly (`fromTo`/`set`). The Studio runtime calls `tl.seek(seconds)` on every registered timeline each frame. Do not call `play()`, the ticker, or ScrollTrigger.

### PixiJS (`packages: ["pixi"]`)

`window.PIXI` is PixiJS 7.4.3. Use the synchronous browser API:

```js
const S = window.STUDIO;
const app = new PIXI.Application({
  view: document.getElementById("stage"),
  width: S.width,
  height: S.height,
  backgroundAlpha: 0,
  antialias: true,
  autoStart: false,
  sharedTicker: false,
  preserveDrawingBuffer: true,
  resolution: 1,
});
app.ticker.stop();
const dot = new PIXI.Graphics().beginFill(0xff6b35).drawCircle(0, 0, 80).endFill();
app.stage.addChild(dot);
S.onFrame((seconds, progress) => {
  dot.x = S.width * (0.25 + progress * 0.5);
  dot.y = S.height * 0.5;
  app.renderer.render(app.stage);
});
```

Rules that matter for determinism: `autoStart: false`, `sharedTicker: false`, stop/ignore the ticker, no rAF, no `Math.random` for layout/motion; update the stage from `onFrame` and call `app.renderer.render(app.stage)`. Wrap creation in `try/catch` and fall back to Canvas2D/SVG if WebGL fails. PixiJS v7 is vendored deliberately for its synchronous Application + UMD browser build.

### Anime.js (`packages: ["anime"]`)

`window.anime` is Anime.js 5.1.0 (v5 API: `createTimeline`/`animate`). Create paused timelines with `autoplay: false` and seek them from `onFrame`:

```js
const S = window.STUDIO;
const tl = anime.createTimeline({ autoplay: false, defaults: { ease: "outExpo", duration: 800 } });
tl.add("#title", { x: [-80, 0], opacity: [0, 1] }, 0);
tl.add("#bar", { scaleX: [0.1, 1], duration: 1400 }, 200);
S.onFrame((seconds) => tl.seek(seconds * 1000));
```

Do not call `play()` or run autoplay animations; targets can be DOM/SVG elements or plain JS objects (render object values yourself each frame). Use seeded/fixed randomness (`anime.createSeededRandom` if needed).

### Manual selection

In AI Browser Studio open a project → **Edit project** → tick the packages your code uses under **In-page packages** → **Save as new version**. The preview/capture will then inline exactly those runtimes. If a package is not ticked, its global is undefined and the scene fails inspection (the AI agent may repair it).

## FFmpeg & Playwright runbook

```bash
# 1) Web app
pnpm install
pnpm --filter @imagineer/web dev          # or build + start

# 2) Browser worker — Playwright + Chromium + FFmpeg (browser scenes)
cp services/browser-renderer/.env.example services/browser-renderer/.env
# SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, CHROMIUM_PATH, FFMPEG_PATH, FFPROBE_PATH
pnpm --filter @imagineer/browser-renderer start

# 3) Render worker — FFmpeg + resvg (compositions + production finals)
cp services/render-worker/.env.example services/render-worker/.env
# SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
pnpm --filter @imagineer/render-worker start

# Set BROWSER_RENDER_ENABLED=true on the web app to enable browser clip renders.
```

- The **web app** only queues jobs, previews (live iframe) and polls.
- The **browser worker** uses Playwright's isolated Chromium (headless; network blocked) to load compiled HTML and capture frames. Chromium's WebGL uses SwiftShader in this environment; there is no GPU.
- **FFmpeg** is invoked by both workers and by the native `video-renderer`; the browser worker's clip durations are capped by the Cinematic studio presets (Preview ≤12s, Standard ≤6s, Cinematic ≤4s).
- **No service-role key** is used by the web app (media cleanup runs under the member session with admin RLS policies).

### Local worker startup (this macOS host)

On this machine the system DNS is blocked for spawned processes and Node 26.x aborts on package imports (`std::bad_alloc`), so both workers are started with **Node 20** (nvm) plus a small preload that maps the Supabase host to its Cloudflare IPs and stubs the unused Realtime WebSocket:

```bash
# render worker (single-threaded frame raster is forced for local Node 20: RENDER_WORKERS=1 is in .env)
cd services/render-worker
set -a; source .env; source ../../.secrets/supabase.env; set +a
export PATH="$HOME/.nvm/versions/node/v20.20.2/bin:$PATH"
export NODE_OPTIONS="--require \"$(cd ../.. && pwd)/scripts/local-worker-preload.cjs\""
node_modules/.bin/tsx src/main.ts

# browser worker (Playwright + Chromium headless shell + ffmpeg)
cd services/browser-renderer
set -a; source .env; set +a
export PATH="$HOME/.nvm/versions/node/v20.20.2/bin:$PATH"
export NODE_OPTIONS="--require \"$(cd ../.. && pwd)/scripts/local-worker-preload.cjs\""
node_modules/.bin/tsx src/main.ts
```

The inner quotes matter: `NODE_OPTIONS` splits on whitespace and this repo path contains spaces. Equivalent preload copy:
`cp scripts/local-worker-preload.cjs /tmp/th_worker.cjs && NODE_OPTIONS="--require /tmp/th_worker.cjs"`.

- `services/browser-renderer/.env` points `CHROMIUM_PATH` / `HYPERFRAMES_BROWSER_PATH` at Playwright's cached `chrome-headless-shell` and `FFMPEG_PATH` / `FFPROBE_PATH` at Homebrew's binaries.
- The local HTTP proxy at `http://127.0.0.1:8899` truncates large streamed downloads (it returned a 241 KB prefix of a 1.8 MB storage object), which is why the workers use direct connections with the preload instead of `HTTP_PROXY`.
- `RENDER_WORKERS=1` avoids the frame-worker thread path (`--import tsx` fails inside worker threads on Node 20). Renders are slower but complete.
- Production containers should install Node 22+, Chromium, FFmpeg/ffprobe and normal DNS; the preload and single-worker flag are local-sandbox workarounds only.

## Background removal — rembg microservice

`services/rembg-service/` is a standalone FastAPI microservice wrapping [rembg](https://github.com/danielgatis/rembg) (`rembg[new]`, ONNX) for transparent-background cutouts. It is **not** a video-render tool and the web app does not call it yet; it is an HTTP service ready for agent tools, asset pipelines and batch jobs.

| Item              | Value                                                                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start             | `cd services/rembg-service && ./start-local.sh` (Python 3.11 `.venv311` + uvicorn on `http://0.0.0.0:8080`)                                                                                                         |
| Health            | `GET http://127.0.0.1:8080/health` → `{"status":"ok","model":"isnet-general-use"}`                                                                                                                                  |
| Remove background | `POST /remove` multipart `file` → RGBA PNG. Optional: `model`, `alpha_matting`, `alpha_matting_foreground_threshold` (240), `alpha_matting_background_threshold` (10), `alpha_matting_erode_size` (10), `only_mask` |
| Batch             | `POST /remove-batch` multipart `files` (repeat the field) → ZIP of `nobg_<name>.png`                                                                                                                                |
| Default model     | `isnet-general-use` (~179 MB; cached under `/tmp/.rembg/models/isnet-general-use/` with `HOME=/tmp`; override with `REMBG_HOME` / `U2NET_HOME`, or pick per request with `model=`)                                  |
| Docs              | `services/rembg-service/README.md`                                                                                                                                                                                  |

- Python 3.11 is required here (onnxruntime has no wheels for the host's 3.15 Python); the venv is `services/rembg-service/.venv311`.
- Model downloads and pip traffic go through `http://127.0.0.1:8899` on this host; `start-local.sh` exports the proxy and keeps the model cache out of the sandboxed home directory.
- Docker: `docker build -t imagineer-rembg services/rembg-service && docker run --rm -p 8080:8080 imagineer-rembg` (weights download on first use; mount a volume for offline use).
- Verified: health, single cutout (RGBA with alpha 0–255), `alpha_matting=true`, `only_mask=true` (8-bit grayscale mask), batch ZIP, and `400 {"detail":"File must be an image"}` for non-images.

## Cinetic Studio — motion-design agent skill

**Installed** (v3, MIT): the **`cinetic-studio`** skill is vendored at `.agents/skills/cinetic-studio/` (copy at `.claude/skills/cinetic-studio/`) and recorded in `skills-lock.json`; the workspace skill catalog now exposes `cinetic-studio`. Its Python environment is at `.venv-cinetic/bin/python` (numpy, scipy, skia-python, uharfbuzz, opencv-python-headless; FFmpeg/ffprobe on PATH). Setup: `bash scripts/setup-cinetic-studio.sh`.

**How it is used:** ask the agent to "use Cinetic Studio" for a launch film, feature update, visual article, kinetic type or VFX piece; the agent writes the film code in a project folder, renders locally with the skill's `stage.py` / `fx.py` / `sound.py` tools and FFmpeg, and reviews the exported file. It delivers the MP4 plus editable source. See `docs/CINETIC_STUDIO.md` for the install, verification and tool map.

**In-app:** a built-in Skill Library technique **"Cinetic Studio Direction"** is seeded (migration `20261229000000_cinetic_studio_skill.sql`, applied live) so the AI Director can select Cinetic's pacing/motion direction as creative guidance for future productions. The web app does not execute the Cinetic Python scripts; automatic in-app Cinetic rendering would be a separate renderer job. The Remotion v2 kit is not installed (Remotion remains unwired).

## Batch 1 — Hermes Agent, CLI-Anything, Baku

**Installed / integrated** (worker-hosted, optional): Hermes Agent (MIT autonomous agent), the CLI-Anything Blender harness (Apache-2.0 repo / MIT harness metadata — review), and the Baku headless-Blender adapter (GPL-3.0-or-later external process; unavailable on this macOS Intel host, supported on Linux x86_64 / macOS Apple Silicon / Windows x64). They are registered in the Capability Catalogue/Blueprints and exposed through the `services/batch1-bridge` MCP bridge and Connectors presets. Setup: `bash scripts/setup-batch1.sh`; full details, env vars, verification and limits: [`docs/BATCH1_INTEGRATION.md`](./BATCH1_INTEGRATION.md). Existing Blender MCP usage below remains unchanged.

## Blender via the existing Connectors path

Blender 4.5.17 is installed at `/Applications/Blender.app` (Homebrew cask; `/usr/local/bin/blender` wrapper). It is **not started or driven by the web app**, and the normal Blender MCP path needs Blender running with its add-on server on the same machine as the worker that executes connectors:

1. In Blender: install/enable the **BlenderMCP** add-on and start its server (default `127.0.0.1:9876`).
2. In Imagineer: **Connectors** → **Add MCP server**: transport `stdio`, command `uvx` (or the Python/CLI where you installed `blender-mcp`), args `blender-mcp`, env `BLENDER_HOST=127.0.0.1`, `BLENDER_PORT=9876`.
3. **Discover tools** (queues a `discover` job on the worker), then call a tool with a JSON argument object (e.g. `get_scene_info`).
4. Save image/GLB outputs to the **Asset Library**. The current renderer consumes images (and existing video), not GLB geometry: render a still or frame sequence in Blender and use the images in Quick Reel / a production / a composition. Direct Blender→MP4 rendering inside Imagineer is not wired.

**Security/licence:** Blender MCP is GPL-3.0+ from v2.4.0 and exposes arbitrary Python inside Blender over an unauthenticated local socket by design (`execute_blender_code`). Use only on a trusted local worker. In this non-interactive environment, launching the Blender binary from the web server hung/timed out during probing; the page reports the install from the app bundle/Caskroom metadata and never launches Blender itself.

## Why Remotion and Motion Canvas are not wired

The repository evaluated motion engines in `docs/MOTION_ENGINE_EVALUATION.md` and `docs/ENGINE_INTEGRATION.md`:

- **Remotion** — a React video framework with a Node renderer. The licence is free only for individuals/non-profits/companies ≤3 employees; other commercial use needs a Remotion company licence. It would duplicate the existing render pipelines. It is not installed. Standalone use is possible in a licensed project (e.g. `npx create-video@latest`, `npx remotion render …`), but its output is an external MP4 and is not directly uploaded into Imagineer's timeline today.
- **Motion Canvas** — has no Node renderer; rendering needs a real browser + Vite dev server (`@motion-canvas/ffmpeg` is GPLv3 and bundles GPL ffmpeg-static). It is registered as an unavailable engine in `packages/video-renderer/src/engines.ts` and is not installed.

If you have a licence/business need for either, the correct route is a deliberate engine-seam implementation (a Node/Chromium sidecar worker behind `RenderEngine`) rather than an ad-hoc parallel pipeline. The in-app page explains standalone commands and this constraint.

## What was verified

- **Unit tests:** `pnpm --filter @imagineer/web exec vitest run src/lib/browser-studio` → **64 passed** (html builder, agent, templates, types), including a new test asserting PixiJS/Anime.js runtimes inject in order with real vendored code, and the updated allowlist rejection message.
- **Real Chromium smoke (same pipeline as the browser renderer):** built documents through `buildBrowserStudioHtml` and rendered them via `services/browser-renderer`'s `openScenePage` + deterministic `imagineer:frame` events:
  - PixiJS: `packages: ["pixi"]`, `PIXI.VERSION = 7.4.3`, WebGL renderer (`webgl`) created in the sandbox, frames at 0.1 s / 1.5 s / 2.8 s render non-blank, differ over time, and the repeated 1.5 s frame is pixel-identical; zero page errors.
  - Anime.js: `packages: ["anime"]`, `anime.version = 5.1.0`, paused timeline `.seek(seconds*1000)` produces visible progression, repeated frame pixel-identical, zero page errors.
  - Screenshots were inspected (`/tmp/studio-tools-smoke/pixi-mid.png`, `anime-mid.png`): PixiJS rendered circles/text; Anime.js animated title/subtitle/bar.
- **Static checks:** `@imagineer/web` typecheck 0 errors, ESLint clean, production build succeeds.
- **Live page:** `/video-tools` probes FFmpeg, Chromium/Playwright, Blender and vendored versions on this host; the page is linked in the Studio sidebar.

The temporary smoke script used for the Chromium run is not committed; the runtimes and page are what ship.

## Files

New:

- `vendor/studio/pixi/` — `pixi.min.js` (PixiJS 7.4.3), `LICENSE`, `README.md`, `package.json`.
- `vendor/studio/anime/` — `anime.umd.min.js` (Anime.js 5.1.0), `LICENSE.md`, `README.md`, `package.json`.
- `apps/web/src/lib/browser-studio/vendor/pixi-runtime.ts`, `anime-runtime.ts` — generated by `scripts/studio/build-runtimes.mjs`.
- `apps/web/src/lib/video-tools/status.ts` — tool catalogue, host probes and written instructions.
- `apps/web/src/app/(app)/video-tools/page.tsx` — Video Tools & Guides page.
- `docs/VIDEO_TOOLS.md` — this guide.

Changed:

- `scripts/studio/build-runtimes.mjs`, `scripts/studio/README.md`, `vendor/studio/NOTICE.md`, `THIRD_PARTY_NOTICES.md`.
- `apps/web/src/lib/browser-studio/html.ts` — allowlist/type/injection/messages for `pixi` + `anime`.
- `apps/web/src/lib/browser-studio/agent.ts`, `runtime-source.ts` — package schema max 5, prompts and usage contracts.
- `apps/web/src/lib/browser-studio/service.ts` — package whitelist.
- `apps/web/src/app/(app)/studio/browser/actions.ts`, `_components/browser-studio-editor.tsx`, `apps/web/src/lib/browser-studio/service.ts` — manual package checkboxes on manual save.
- `apps/web/src/lib/browser-studio/html.test.ts` — updated expectations + new runtime test.
- `apps/web/src/config/navigation.ts` — **Video Tools** nav item.
- `docs/WAVE1_2_AI_BROWSER_STUDIO.md`, `README.md` — package list / guide link.

## Known limits

- **In-app animated-code tools are limited to Browser Studio packages.** The native Node/FFmpeg renderer still renders SVG→resvg compositions only; PixiJS/Anime.js are not available as native engines (the prior evaluation's rejection remains true for that worker). GSAP and Three.js are likewise Browser Studio/Cinematic runtimes, not native composition layers.
- **Remotion and Motion Canvas are not in-app.** Installing them would not make them render without a purpose-built worker/sidecar plus licence review (and GPL compliance for Motion Canvas's exporter).
- **Blender needs a running GUI/add-on and an MCP connector on the worker host.** It is not a one-click in-app render engine; no GLB geometry layer exists in the timeline, and the web app cannot launch Blender.
- **Package selection is per-version.** Ticking a package on a manual save only affects the new version; the AI agent can add/remove packages when editing. All package runtimes are embedded inline and increase document size (PixiJS ≈ 450 KB, Anime.js ≈ 130 KB raw source; still well under the 9.5 MB Browser Studio cap).
- **WebGL is software-rendered** on this host (SwiftShader); Three.js/PixiJS scenes are slow at 1080p, especially Cinematic quality. Use Preview first.
- **Host probes vs worker hosts:** the page's “Installed” probe is on the Next.js host; split deployments must install FFmpeg/Playwright/Chromium on the worker hosts. Blender launch/version verification is via filesystem metadata only (launching the binary in this non-interactive environment hung).
- **GSAP licence:** 3.15.0 remains under GreenSock's standard licence, not MIT; existing repository notes call for legal review for competing visual builders.
- **No direct upload of arbitrary video files** into the timeline (so Remotion/Blender-muxed MP4s cannot simply be dropped into a composition); this is a pre-existing platform gap, not introduced here.
- The in-app page is a guide and live status, not an installer. Missing tools (Remotion/Motion Canvas, Blender addon/MCP, worker env/Chromium) require the documented external setup.

## Batch 2 — Rigby2D, Explainer Video

**Integrated** (Batch 2): **Rigby2D** (MIT OR Apache-2.0) as a worker-hosted 2D skeletal character-animation engine (`rigby2d.animate` — rig/edit/validate via its CLI/MCP tools, export sprite sheets/skeleton/Defold, optional video render) and **Explainer Video** (MIT) as an editorial scene engine (`explainer.video` — 132 deterministic Three.js/Canvas/WebGL styles through the existing browser-renderer worker, with a style gallery/preview in `/explainer`). Both are registered in the Capability Registry/Catalogue/Blueprints, surfaced in Connectors, and coordinated by the AI Director; no new queue, worker, storage bucket or DB migration was added. Setup/verification: `bash scripts/setup-batch2.sh`; full details, env vars, verification and limits: [`docs/BATCH2_INTEGRATION.md`](./BATCH2_INTEGRATION.md).
