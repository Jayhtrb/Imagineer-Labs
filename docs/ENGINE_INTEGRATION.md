# Engine & Toolchain Integration — Audit, Matrix, and Architecture

Status: **Phase 1–2 complete; Phase 3 partially implemented (see §6).**
Scope: enhancement of the existing Imagineer Labs application. No rewrite, no second
backend, no schema changes.

This document records what exists, what the three reference repositories actually
provide (verified, not assumed), what was integrated, what was deliberately not
integrated and why, the measured performance baseline, and the phased path to the
Unified Creative Execution Engine.

---

## 1. Existing capability audit (verified)

Workspace: pnpm monorepo, Node 22+ / 26 dev, TypeScript 5.9.3, Next 16.4.6,
React 19.3.1, Tailwind 4.3.5, Zod 4.6.7, Supabase JS 2.120.0 / SSR 0.12.7,
`@resvg/resvg-js` 2.6.2, Monaco 0.57.0, Vitest 5.1.2.

| Package                   | What it owns                                                                                                              | State    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------- |
| `apps/web`                | Next.js App Router UI, server actions, API Hub, Director studio, Creative/Code Mode, Analyzer, Skills, Quick Reel, Absorb | Working  |
| `packages/video-core`     | Composition schema v1, validation, timeline, audio, subtitles, easing, transform                                          | Working  |
| `packages/video-react`    | React/SVG layer renderer + browser player                                                                                 | Working  |
| `packages/video-renderer` | Frame rasterizer (React SSR → SVG → resvg) + ffmpeg encoder                                                               | Working  |
| `packages/director`       | LLM ops, prompts, structured output, compile to composition, review                                                       | Working  |
| `packages/providers`      | Provider adapters (OpenAI-compatible, Anthropic, Gemini, ElevenLabs, Sarvam, HF) + multimodal chat                        | Working  |
| `packages/voice`          | TTS segments, timeline placement, ducking                                                                                 | Working  |
| `packages/images`         | Image prompt proposal, generation, review                                                                                 | Working  |
| `packages/analyzer`       | Reference-video analysis schemas/prompts                                                                                  | Working  |
| `packages/skills`         | Skill schema + built-in skills                                                                                            | Working  |
| `packages/code-mode`      | Composition code operations                                                                                               | Working  |
| `services/render-worker`  | Job claim, ffmpeg render, upload, reference-video probe, keyframe extraction                                              | Working  |
| `services/api`            | Placeholder                                                                                                               | Not used |

Animation primitives that **already exist** (important: the pipeline is not static
by construction):

- `video-core/src/schema.ts`: keyframes (`frame`, `value`, `easing`), per-layer
  `animations[]`, `enter`/`exit` presets, scene `transitionIn`, audio tracks,
  subtitles.
- `video-core/src/easing.ts`: `linear`, `easeIn`, `easeOut`, `easeInOut`,
  `easeOutBack`, `easeOutElastic`, `step`.
- `director/src/compile.ts`: emits entrance presets, floating/emphasis keyframe
  animations, animated bars, transitions; uses the schema's motion primitives.
- `video-renderer`: `rasterizeFrame` (SVG → resvg RGBA), `renderVideo`
  (raw RGBA stream → ffmpeg → H.264/AAC + soft subtitles).

Gaps identified:

1. **Render is fully sequential** — one frame at a time on one core; the dominant
   cost for image-heavy reels.
2. **Style range is narrow** — a handful of layouts/backgrounds and motion
   patterns; the Director selects content structure but not a visual style
   language.
3. **No audio intelligence** — no transcription, beat/transient detection, or
   silence analysis.
4. **No engine seam** — the renderer is the only engine, with no modular
   interface for future engines.

---

## 2. Reference repository audits (verified by clone)

### A. Godzilla675/clip-js-copilot — commit `68c6049`, MIT

- Next 14 + React 18 editor, Express backend, Electron shell; 5 **stdio-only**
  MCP servers exposing 23 tools (ffmpeg, whisper, vision, assets, code-runner).
- **Transcription**: local `whisper.cpp` via `nodejs-whisper` (native CMake/C++17
  toolchain, model download); not an API.
- **FFmpeg**: `fluent-ffmpeg` + `ffmpeg-static` (**GPL-3.0-or-later**) in the
  server; browser export uses `@ffmpeg/ffmpeg` WASM from a CDN.
- **Vision**: no model call. It extracts PNG frames and returns MCP image
  content, but the backend stringifies tool results into the LLM text channel —
  **frames never reach the model as image blocks**. The README's "multimodal
  understanding" is not implemented end-to-end.
- **Remotion**: preview only (`@remotion/player`), no `@remotion/renderer`;
  final export is browser WASM ffmpeg. Remotion's license is free only for
  individuals/non-profits/companies ≤3 employees.
- **Security**: no auth on HTTP/WebSocket, `run_python_script` pip-installs and
  executes arbitrary code, path validation is symlink-escapable.

Verdict: **do not vendor**. Our existing keyframe+vision pipeline is stronger
(real image blocks), our ffmpeg pipeline already exists, and the code-runner is
RCE-by-design. Reusable concepts only: stdio MCP base-server pattern, the
timeline→filtergraph builder, and Pexels/Unsplash providers (needs key and
license handling).

### B. motion-canvas/motion-canvas — commit `7b91435`, MIT packages

- Stable `3.17.2` (2024-12-14); only a 3.18 alpha since. `core`, `2d`, `ui`,
  `player`, `vite-plugin`, `create`, `template` are MIT.
- **`@motion-canvas/ffmpeg` is GPLv3** and bundles a GPL `ffmpeg-static`.
- **No Node renderer exists.** `renderVideo` does not exist in the tree.
  Rendering is browser canvas → localhost HTTP → Vite **dev server** middleware →
  ffmpeg. The exporter throws "FFmpegExporter can only be used locally" outside
  `import.meta.hot`.
- Requires synchronous with a real browser: Chromium plus its system libraries
  (~0.35–0.5 GB image delta; the official Playwright image is ~1.9 GB on disk).
  One Vite process + one page per job; no intra-process parallelism.
- Encode settings (codec/CRF/preset/alpha) are not exposed.

Verdict: **not integrated now**. It cannot run in our ffmpeg-only worker without
adding Chromium and a Vite dev server per job, it adds a GPL obligation, and it
has no headless/Node renderer. The engine seam (§5) is the correct preparation;
a future Chromium sidecar could implement it behind the same interface.

### C. ibelick/motion-primitives — commit `120f64f`, MIT

- 33 copy-paste registry components (not an npm runtime library), all
  `"use client"`, built on `motion` (`motion/react`) + `cn()`; some add
  `react-use-measure` / `lucide-react`. No Radix.
- Upstream pins `motion@11` with React 18; `motion@15` supports React 19 and the
  components only use stable APIs.
- No global CSS/keyframes required; Tailwind 4 compatible.

Verdict: **integrated selectively** — two adapted components, `AnimatedText`
(from `text-effect`) and `SlidingNumber` (from `sliding-number`), used in the
Quick Reel studio experience. The rest are available if a concrete need appears.

---

## 3. Capability & dependency matrix

| Capability                        | Existing implementation                                                             | Proposed source                        | Action                                                | Reason                                                                                                 |
| --------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 2D motion graphics                | Native engine: keyframes, enter/exit, transitions, 7 easings; Director emits motion | Motion Canvas                          | **Defer**                                             | No Node renderer; Chromium + Vite dev server; GPLv3 exporter. Invest in a native style registry first. |
| Animated UI components            | None (`motion` not installed)                                                       | Motion Primitives (MIT)                | **Integrated**                                        | Cheap, MIT, isolated client components; improves studio UX                                             |
| Video editing MCP tools           | None                                                                                | Clip JS Copilot (MIT)                  | **Defer**                                             | Tools duplicate our renderer/ffprobe; MCP base-server pattern is reusable later                        |
| Audio analysis (beats/transients) | None                                                                                | Clip JS Copilot (audio tool is a stub) | **Defer**                                             | Its tool returns []; implement native ffmpeg `silencedetect`/`astats` when needed                      |
| Video transcription               | None                                                                                | Clip JS Copilot local whisper.cpp      | **Defer**                                             | Native toolchain + model ops; prefer OpenAI Whisper API through the existing provider architecture     |
| Frame/vision analysis             | Worker keyframes + real image-block vision (`lib/analyzer/vision.ts`)               | Clip JS Copilot vision-server          | **Skip**                                              | Ours sends actual image blocks; theirs does not. No advantage.                                         |
| 3D scene creation                 | None                                                                                | Blender MCP                            | **Out of scope**                                      | Separate engine; no concrete product use case yet                                                      |
| Video rendering                   | `@resvg/resvg-js` + system ffmpeg + worker queue                                    | Existing + parallel pool               | **Preserved & optimized**                             | No duplicate pipeline; measured gain (§4)                                                              |
| Asset discovery (stock)           | Image providers + workspace library                                                 | Clip JS Copilot Pexels/Unsplash        | **Defer**                                             | Requires new keys, attribution/licensing; not a current blocker                                        |
| Engine orchestration              | None                                                                                | This design                            | **Seam introduced** (`video-renderer/src/engines.ts`) | Modular future engines without touching the worker                                                     |
| Render queue/concurrency          | Worker claims one job at a time; renders with a frame pool                          | Existing                               | **Preserved + tuned**                                 | Job-level concurrency stays 1 per worker; frame-level parallelism added                                |

New dependency: **`motion@15.0.2`** (MIT) in `apps/web`. No other new runtime
dependencies. No Remotion, no ffmpeg-static, no Chromium, no GPL packages.

---

## 4. Performance: measurements

Environment: 4 logical cores, host load average ≈ 5 at measurement time (shared
dev machine, other processes running) — **conservative numbers**. Method:
`packages/video-renderer/scripts/bench.ts` (reproducible; `FRAMES`,
`RENDER_WORKERS`), 1080×1920 / 30 fps demo composition; image-heavy variant adds
a full-frame 1080×1920 JPEG background to every scene.

| Case                                 | Sequential     | Pooled (3 workers)                              | Change            |
| ------------------------------------ | -------------- | ----------------------------------------------- | ----------------- |
| Demo, 60 frames (end-to-end)         | 71.2 ms/frame  | — (startup omitted)                             | baseline          |
| Demo, 240 frames (end-to-end)        | 62.6 ms/frame  | 55.2 ms/frame                                   | **+12 %**         |
| Image-heavy, 120 frames (end-to-end) | 143.8 ms/frame | 112.6 ms/frame                                  | **+22 % (1.28×)** |
| Rasterize only, image-heavy          | 127.7 ms/frame | 95.7 ms/frame (3 w) / 103.2 (2 w) / 105.5 (4 w) | **1.33×**         |

Interpretation:

- The sequential renderer is the bottleneck: React SSR → SVG → resvg per frame.
- On this **contended** 4-core host, 3 workers give ~1.2–1.3×; on a dedicated,
  idle worker CPU the expected gain is ~2–2.5× (the raster-only scaling is
  already 1.33× under load).
- 3 workers is the sweet spot; 4 oversubscribes (slower). ffmpeg/x264 competes
  for cores, so the pool is capped at `min(3, cores−1)`.
- Short renders (<24 frames) stay sequential to avoid worker start-up cost.

The pool preserves output order and the sequential path, so quality is
identical; only wall time changes. `RENDER_WORKERS=1` restores the old behavior.

Known further opportunities (not implemented, need measurement):

- Cache rasterized frames for truly static holds.
- Pre-rasterize static image backgrounds instead of re-decoding them per frame.
- Preview-quality render pass (half resolution / lower fps) for the studio.
- Encode-time tuning (`preset`/`crf`) exposed as user-visible quality options.

---

## 5. Target architecture: Unified Creative Execution Engine

Conceptual flow (implemented today only where noted):

```
AI Creative Director (exists)
  brief → plan → storyboard → composition
        ↓
Production Orchestrator (design; today: web server actions + worker queue)
  plan → executable tasks → engine selection → scheduling/retries/progress
        ↓
Creative execution capabilities
  ├─ Motion Graphics Engine   [native: exists]      [Motion Canvas: deferred]
  ├─ Visual Asset Engine      [exists]
  ├─ Audio Intelligence       [voice exists; transcription/beats: missing]
  ├─ 3D Production Engine     [not started; no use case yet]
  └─ Video Intelligence       [analyzer + keyframes + vision: exists]
        ↓
Unified Composition & Rendering
  normalized spec → native renderer (resvg + ffmpeg) → MP4
```

Introduced seam (real code, `packages/video-renderer/src/engines.ts`):

```ts
interface RenderEngine {
  id: "native" | "motion-canvas";
  name: string;
  available(): { available: boolean; reason?: string };
  render(options: RenderVideoOptions): Promise<RenderResult>;
}
```

- `native` is available and wraps the existing renderer.
- `motion-canvas` is registered but unavailable with a machine-readable reason;
  a future Chromium-capable worker can implement it without changes to the
  worker or composition pipeline.
- The worker continues to call `renderVideo` exactly as before, so this change
  is additive and safe.

Next architectural steps (Phase 4):

1. **Style registry** in `packages/director`: a typed `visualStyle` on the
   brief (e.g. `kinetic`, `editorial`, `infographic`, `cinematic`, `tech`) that
   maps to concrete compiler rules (layouts, easings, transition set, background
   effects). The Director selects a style; the compiler materializes it with
   existing primitives. No schema/DB change required (brief already persists).
2. **Execution plan DTO** between Director and worker: a versioned, validated
   plan (scenes, asset jobs, engine id, quality) so independent tasks can run
   concurrently and retries are idempotent.
3. **Audio intelligence**: OpenAI Whisper transcription via the existing
   provider layer (audio → word timings), then native ffmpeg beat/silence
   analysis for beat-synced cuts. Replaces the need for Clip JS Copilot's
   whisper tooling.
4. **Engine expansion**: Motion Canvas only with a Chromium-capable worker image
   (GPL boundary handled by using the MIT image-sequence exporter + our ffmpeg);
   Remotion not adopted (license threshold).

---

## 6. What was implemented in this phase

1. **Parallel frame renderer** (`packages/video-renderer/src/pool.ts`,
   `frame-worker.ts`): ordered, backpressure-aware worker-thread pool with
   cancellation; sequential fallback; `workerCount` option and `RENDER_WORKERS`
   env; default `min(3, cores−1)`, used for ≥24 frames. Tests: 22 renderer tests
   pass (pool is exercised by the voice-mixing render test).
2. **Motion Primitives** (`apps/web/src/components/motion/`):
   - `AnimatedText` adapted from `text-effect` (char/word/line, five presets),
     used for the Quick Reel completion headline.
   - `SlidingNumber` adapted from `sliding-number`, used for the live progress
     readout in the Quick Reel runner.
   - Dependency: `motion@15.0.2` (MIT), client-only, isolated.
3. **Engine seam** (`packages/video-renderer/src/engines.ts` + tests): native
   engine available; Motion Canvas registered but unavailable with a concrete
   reason. Exported from the package index.
4. **Benchmark script** (`packages/video-renderer/scripts/bench.ts`):
   reproducible sequential vs pooled measurements.
5. **No database or infrastructure changes.** No migrations. No schema changes.
   Provider credentials and RLS untouched.

Deliberately **not** implemented: Motion Canvas runtime, Remotion, Clip JS
Copilot code, local whisper, stock-asset providers, 3D/Blender, style registry
(designed above, next phase).

---

## 7. Deployment & environment

- Web app: new client dependency `motion@15.0.2`; rebuild/redeploy as usual.
- Render worker: no new dependency. `RENDER_WORKERS` (optional) caps the pool
  (default `min(3, cores−1)`; `1` = legacy sequential). Frame workers are
  Node worker threads running the TS worker entry through the existing `tsx`
  dependency (`--import tsx`), so the current image works unchanged.
- Memory: each worker holds one copy of the composition (including inlined
  image data URLs) plus one RGBA frame at a time; for 1080×1920 that is
  ~8 MB/frame plus the composition. Budget ~150–250 MB extra with 3 workers on
  image-heavy compositions; reduce `RENDER_WORKERS` on small hosts.
- Motion Canvas is not deployed and requires no image changes; if it is added
  later, the worker image must gain Chromium + system libs (~0.35–0.5 GB).
- No secrets were added or exposed.

---

## 8. Verification

- `pnpm --filter @imagineer/video-renderer typecheck` — clean.
- `pnpm --filter @imagineer/video-renderer test` — 22/22 pass.
- `pnpm --filter @imagineer/web typecheck` — clean.
- `pnpm --filter @imagineer/web lint` — clean.
- `pnpm --filter @imagineer/web build` — succeeds.
- Benchmarks reproducible via `pnpm --filter @imagineer/video-renderer bench`.

## 9. Known limitations

- Benchmarks were taken on a contended 4-core host; production gains depend on
  worker CPU and should be re-measured on the deployment host.
- ffmpeg encoding competes with the pool for cores; the pool does not accelerate
  encode-bound renders.
- Motion Canvas remains unavailable for a strong, documented reason; the seam
  makes it an additive future change.
- Style range is still the largest visual gap; the style registry is designed
  but not implemented.
- Audio intelligence (transcription/beats) is not implemented.
