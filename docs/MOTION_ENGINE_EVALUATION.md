# Motion Engine Alternatives & Integration — Technical Evaluation

Status: **Phase 1–5 complete for this evaluation cycle.** No production rendering
technology was replaced. The evidence supports extending the existing native
engine; the eight proof scenes, benchmark harness, and determinism tests are in
the repository.

Companion documents: [ENGINE_INTEGRATION.md](ENGINE_INTEGRATION.md) (earlier
engine seam + frame pool), [benchmarks/contact-sheet.png](benchmarks/contact-sheet.png),
[benchmarks/scene-results.json](benchmarks/scene-results.json).

---

> **Update (Video Tools follow-up):** the rejections below apply to the **native Node/SVG→resvg→FFmpeg renderer**. Separately, Imagineer's **Browser Studio** (isolated Chromium + FFmpeg, Playwright) now also supports **PixiJS 7.4.3** and **Anime.js 5.1.0** as inlined browser runtimes, alongside Three.js and GSAP, driven deterministically through `STUDIO.onFrame`. Remotion and Motion Canvas remain unintegrated. See [VIDEO_TOOLS.md](VIDEO_TOOLS.md).

## 1. Executive summary

The candidate libraries were evaluated against the production constraint that is
non-negotiable: **deterministic, stateless frame rendering in Node.js with no
browser/Chromium, no Vite dev server, ending in FFmpeg.**

Findings:

1. **No external runtime animation/rendering engine passes.** Motion Canvas was
   already rejected. Three.js, PixiJS, Motion One, Framer Motion, Popmotion and
   the GSAP/Anime runtimes all either require a browser/GPU, cannot be sampled at
   an arbitrary frame, or add a second rendering pipeline. None adds a capability
   the native SVG→resvg path cannot express for our target output.
2. **The native engine is far more capable than assumed.** Eight production
   scenes — cinematic title, animated infographic, 2.5D card transitions, kinetic
   typography, particles/glow, animated charts, stylized blueprint explainer, and
   product presentation — were built **only** from the existing schema primitives
   (shapes, gradients, text, shadows, keyframes, typewriter, stroke draw). See the
   contact sheet; all eight are deterministic and byte-identical across renders.
3. **The dominant performance cost was identified and fixed in the demo content:**
   large per-frame gaussian `blur` layers cost ~7–10× more than radial-gradient
   falloff. Removing redundant blur from large glows took two scenes from 86 s and
   98 s to 8.0 s and 13.6 s (same 150 frames at 1080p).
4. **The real visual gap is authoring, not rendering:** a style registry, reusable
   procedural components (glow, particles, cards, charts, grids, kinetic text), a
   few schema primitives (counter, skew/perspective, blend modes, path shapes),
   and a QA gate. These are native work, not a new engine.
5. **Compile-time anime.js (MIT) is the only viable library adoption**, as a
   keyframe baker (Node, `seek()` random access, seeded random). GSAP works too
   but its Webflow "no competing visual builder" clause needs legal sign-off. Both
   are optional; our compiler already bakes keyframes.

---

## 2. Existing capability vs missing capability inventory

Present and working (verified in the repository, exercised by the showcase):

| Capability                                                                                | Where                        | Status  |
| ----------------------------------------------------------------------------------------- | ---------------------------- | ------- |
| Composition schema v1: scenes, layers, timing, audio, subtitles                           | `video-core`                 | Present |
| Keyframes + 7 easings, per-layer animations, enter/exit presets                           | `video-core`                 | Present |
| Scene transitions: fade, slide, wipe, zoom                                                | `video-core` + `video-react` | Present |
| Text: weights 400–800, letter spacing, line height, gradients, drop shadow, typewriter    | `video-react`                | Present |
| Shapes: rect, ellipse, polygon, line, stroke, stroke width, corner radius, stroke draw-on | `video-react`                | Present |
| Fills: solid, linear gradient, radial gradient                                            | `video-core`                 | Present |
| Effects: layer blur (`feGaussianBlur`), text shadow (`feDropShadow`), image clip          | `video-react`                | Present |
| Composition compiler + AI Director motion (entrances, float, emphasis, bars)              | `director`                   | Present |
| Deterministic renderer: React SSR → SVG → resvg → RGBA → ffmpeg                           | `video-renderer`             | Present |
| Parallel frame pool, progress, cancellation                                               | `video-renderer`             | Present |
| Render worker: claim, render, upload, probe, keyframes                                    | `render-worker`              | Present |
| Engine seam (`RenderEngine` registry)                                                     | `video-renderer`             | Present |

Missing / weak (the actual gap):

| Gap                                      | Impact                                       | Native remedy                                   |
| ---------------------------------------- | -------------------------------------------- | ----------------------------------------------- |
| Style registry selected by the Director  | Scenes repeat one visual language            | `visualStyle` on the brief → compiler rule sets |
| Reusable procedural motion components    | Each scene re-invents particles/cards/charts | `@imagineer/motion-kit` layer generators        |
| Numeric counter interpolation            | Infographic numbers are static/typewriter    | `counter` text primitive                        |
| Skew / perspective                       | True 3D-style cards limited to 2.5D          | `skewX`/`skewY` transform                       |
| Blend modes / masks                      | Glows can't screen-add; no masks             | `blend` property + mask layers                  |
| Arbitrary path data                      | No logo paths/illustrations                  | `path` shape with `d`                           |
| Display/handwritten fonts                | One bundled family (Inter)                   | License + bundle additional fonts               |
| Audio intelligence (beats/transcription) | No beat-synced cuts                          | ffmpeg analysis + Whisper API                   |
| Post effects (bloom, grain, LUT)         | Limited cinematic finish                     | `sharp` compositing pass (optional)             |

---

## 3. Technology evaluation matrix

Versions/licenses verified 2026-12-12 via npm registry metadata and repository
inspection. "Node render" means deterministic RGBA/SVG frames in Node with no
browser; "random access" means sampling at an arbitrary frame without stepping.

### Animation systems

| Candidate                       | Version  | License                              | Node render                                    | Random access                               | Emits frames/SVG     | Verdict                                 | Evidence / reason                                                                                                                                                                          |
| ------------------------------- | -------- | ------------------------------------ | ---------------------------------------------- | ------------------------------------------- | -------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **anime.js**                    | 5.0.1    | MIT                                  | Yes (plain objects; explicit Node tick branch) | **Yes** (`seek(ms)`, tested 0/500/1200/250) | No (mutates objects) | **ADAPT** (compile-time keyframe baker) | Zero deps; `createSeededRandom`; deterministic across fresh instances. Use at authoring time, bake numeric keyframes into the schema; zero render cost.                                    |
| **GSAP**                        | 3.15.1   | Webflow Standard "No Charge" license | Yes (plain objects)                            | Yes (`seek`)                                | No                   | **ADAPT** (legal review)                | Works in Node; but Prohibited Uses include tools that materially assist competing visual animation builders → counsel sign-off; global timeline needs cleanup; no LICENSE file in tarball. |
| **Motion One / @motionone/dom** | 10.18.0  | MIT                                  | **No**                                         | No                                          | No                   | **REJECT**                              | WAAPI `element.animate`; throws without a real element; last publish 2024-06.                                                                                                              |
| **Framer Motion / `motion`**    | 15.0.2   | MIT                                  | **No**                                         | No                                          | No                   | **REJECT** for rendering                | `motion-dom` frame batcher is a no-op when `requestAnimationFrame` is undefined; values stay 0. **Keep for UI only** (Motion Primitives, already integrated).                              |
| **Popmotion**                   | 11.0.5   | MIT                                  | Math only                                      | No                                          | No                   | **REJECT**                              | Stateful accumulator + framesync driver; last publish 2022-08; duplicates our easing/interpolation.                                                                                        |
| **Motion Primitives**           | registry | MIT                                  | N/A (UI)                                       | N/A                                         | No                   | **ADOPT (UI only)**                     | Copy-paste React components; `motion` runtime; used for AnimatedText + SlidingNumber. Not a video renderer.                                                                                |

### Graphics / rasterization / WebGL

| Candidate                      | Version | License      | Browser/GPU              | Native deps                  | RGBA→ffmpeg                        | Verdict                          | Evidence / reason                                                                                                |
| ------------------------------ | ------- | ------------ | ------------------------ | ---------------------------- | ---------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **@resvg/resvg-js** (baseline) | 2.6.2   | MPL-2.0      | No                       | Prebuilt N-API (4.4 MB)      | Yes                                | **KEEP**                         | CPU-only, deterministic, dependency-free vector rasterizer; already the pipeline.                                |
| **@napi-rs/canvas**            | 1.2.1   | MIT          | No                       | Prebuilt N-API (~36 MB)      | Yes (premultiplied)                | **EXPERIMENT** (post/compositor) | Skia in Node; useful only for effects SVG is bad at (complex particles/compositing). Not needed by the 8 scenes. |
| **skia-canvas**                | 4.0.2   | MIT          | No                       | Prebuilt N-API (~31 MB)      | Yes (unpremultiplied, `gpu:false`) | **EXPERIMENT**                   | Same role; documented faster than node-canvas; another rasterizer to maintain.                                   |
| **canvas (node-canvas)**       | 3.2.5   | MIT          | No                       | Cairo/prebuilds              | Yes (BGRA)                         | **ADAPT** (alternative)          | Slower; no advantage over napi-rs.                                                                               |
| **three.js**                   | 0.187.0 | MIT          | **Yes** (WebGL + DOM)    | none                         | No (GPU framebuffer)               | **REJECT**                       | `WebGLRenderer` creates a DOM canvas; Node gives scene-graph math only.                                          |
| **pixi.js**                    | 8.23.0  | MIT          | **Yes** (WebGL/WebGPU)   | `@pixi/node` pulls canvas+gl | No                                 | **REJECT**                       | Browser-less path is exactly canvas+gl+Xvfb — the stack we forbid.                                               |
| **gl (headless-gl)**           | 8.1.6   | BSD-2-Clause | No (but needs Xvfb/Mesa) | node-gyp/native              | Yes (readPixels, flip)             | **EXPERIMENT** (3D only)         | Pixels differ across hosts/arches; fails strict determinism unless pinned.                                       |
| **sharp**                      | 0.35.6  | Apache-2.0   | No                       | Prebuilt libvips             | Yes (raw RGBA)                     | **ADAPT** (post FX)              | Bloom/grain/LUT/composite pass after resvg; only if a specific look cannot be SVG.                               |

### Creative workflow repositories

| Repo                | Commit       | License                                                                     | Runtime requirement                                                                                | Reusable artifacts                                                          | Verdict                                                                                                                                 |
| ------------------- | ------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Clip JS Copilot** | 68c6049      | MIT                                                                         | Node + local whisper.cpp; browser WASM ffmpeg; Remotion preview                                    | 5 stdio MCP servers / 23 tools; ffmpeg filtergraph builder; asset providers | **REJECT code** (RCE code-runner, unauthenticated, Remotion license, vision claim not implemented); borrow MCP layout + asset providers |
| **Lemo-Opuscar**    | 439b98a      | Code MIT, **style docs/prompts CC BY-NC 4.0** (commercial license required) | **Chromium** (playwright-core) + ffmpeg 7+                                                         | 99 style packs (style-as-prompt contract), readcheck QA gate, offline TTS   | **ADAPT patterns** (style contract + readcheck) or license the style corpus; do not vendor                                              |
| **Video Shotcraft** | 24243ef      | Apache-2.0 code; **Remotion license**; per-item SFX credits                 | Remotion + headless Chrome + Vite workbench                                                        | 125 shot cards, Ink Press template, SFX frame table, CapCut/JianYing export | **ADAPT patterns** (shot-card taxonomy, SFX beat table); do not vendor Remotion                                                         |
| **Blender MCP**     | 7bb4106      | **GPL-3.0-or-later** (MIT only ≤ v2.3.4)                                    | **Blender GUI** running + addon; unauthenticated socket; `execute_blender_code` = arbitrary Python | 17 MCP tools, 3D asset search                                               | **REJECT** (copyleft + GUI dependency + RCE surface); optional isolated 3D experiment only                                              |
| Motion Canvas       | (prior turn) | MIT core, **GPLv3 exporter**                                                | Browser + Vite dev server                                                                          | —                                                                           | **REJECT** (already decided; no Node renderer)                                                                                          |

---

## 4. Benchmark methodology and results

Environment (recorded): Intel Core **i3-1000NG4, 2 cores / 4 threads**, 1.1 GHz,
**8 GB RAM**, macOS; Node **26.6.0**, pnpm **10.28.0**, ffmpeg **9.0.2**; resolvers:
`@resvg/resvg-js 2.6.2`. Canvas **1920×1080, 30 fps**. Host was otherwise lightly
loaded; the 2 physical cores bound parallel scaling. All numbers are **observed**,
not estimates.

Method (`packages/video-renderer/scripts/showcase/render.ts`):

- Each scene: 3 still frames + one full MP4 + one repeated still (determinism).
- Timing covers the full render (rasterize + ffmpeg encode + mux); `maxRSS` is
  `process.resourceUsage().maxRSS`; CPU% is `process.cpuUsage()` delta over wall
  time (100% = one core).
- Durations use repeated scenes with 12-frame crossfades: 150 / 426 / 840 frames.
- Default frame pool (3 workers on this 4-thread host) for ≥24 frames.

### 4.1 Proof scenes (5 s each, 150 frames)

| Scene                        | ms/frame | fps   | Peak RSS | CPU  | Deterministic |
| ---------------------------- | -------- | ----- | -------- | ---- | ------------- |
| Cinematic title              | 120.4    | 8.31  | 640 MB   | 251% | yes           |
| Animated infographic         | 53.0     | 18.88 | 711 MB   | 218% | yes           |
| 2.5D card transitions        | 53.4     | 18.71 | 742 MB   | 219% | yes           |
| Kinetic typography           | 91.0     | 10.99 | 745 MB   | 242% | yes           |
| Particles & glow             | 68.6     | 14.58 | 779 MB   | 244% | yes           |
| Animated charts              | 57.2     | 17.48 | 781 MB   | 193% | yes           |
| Stylized blueprint explainer | 54.8     | 18.24 | 791 MB   | 231% | yes           |
| Product presentation         | 56.5     | 17.69 | 809 MB   | 223% | yes           |

### 4.2 Duration scaling (cinematic, repeated scenes)

| Target | Frames | Total  | ms/frame | fps  |
| ------ | ------ | ------ | -------- | ---- |
| 5 s    | 150    | 18.1 s | 121.0    | 8.27 |
| 15 s   | 426    | 50.4 s | 118.2    | 8.46 |
| 30 s   | 840    | 98.7 s | 117.5    | 8.51 |

Per-frame cost is flat across durations (no queue/memory degradation).

### 4.3 Parallelism (particles scene, 150 frames)

| Workers        | ms/frame | Peak RSS | CPU  |
| -------------- | -------- | -------- | ---- |
| 1 (sequential) | 90.6     | 238 MB   | 95%  |
| 2              | 80.7     | 517 MB   | 170% |
| 3              | 79.4     | 680 MB   | 205% |

On this 2-core host, 3 workers give ~1.14×; the earlier 4-core dev host gave
~1.28–1.33×. Memory scales ~230 MB/worker (composition copy + frame buffers).

### 4.4 Cold vs warm (cinematic 5 s)

| Run                                | ms/frame | Total  |
| ---------------------------------- | -------- | ------ |
| Cold (fresh process, first render) | 118.6    | 17.8 s |
| Warm 1 (same process)              | 111.1    | 16.7 s |
| Warm 2                             | 109.8    | 16.5 s |

Cold-start overhead ≈ 1.3 s (~7%): module load, font load, first resvg use.

### 4.5 Performance finding: per-frame blur cost

Initial showcase used large `feGaussianBlur` glow layers. The unoptimised render
times (from artifact timestamps, same 150-frame scenes) vs after replacing the
blur with the existing radial-gradient falloff:

| Scene                                | With large blur | Without (gradient falloff) | Speedup     |
| ------------------------------------ | --------------- | -------------------------- | ----------- |
| 2.5D card transitions                | 86 s (573 ms/f) | 8.0 s (53.4 ms/f)          | **10.7×**   |
| Kinetic typography                   | 98 s (653 ms/f) | 13.6 s (91.0 ms/f)         | **7.2×**    |
| Infographic (never had a large blur) | 11 s            | 7.9 s                      | — (control) |

This is the single most important production finding: **avoid per-frame large
gaussian blurs**; use radial gradients for glow and pre-render/cache only where a
real blur is essential. The Director compiler should follow the same rule.

### 4.6 Determinism & quality

- Every scene: re-rendered frame hash identical across renders. New test
  `scripts/showcase/showcase.test.ts` asserts byte-identical stills in CI.
- Visual quality: see [benchmarks/contact-sheet.png](benchmarks/contact-sheet.png)
  (4×2 grid of the eight scenes). The set reads as designed motion graphics, not
  title cards; gradients, layered glows, shadows, depth via rotation, charts and
  diagrams are all native.
- Quality gaps observed: no true perspective/skew (2.5D only), no blend modes or
  masks, no arbitrary path data, one bundled font family, counters simulated by
  typewriter. These bound the current ceiling and define the next native work.

---

## 5. Recommended stack

**Rendering & animation (production worker):**

1. **Native engine** — React SSR → SVG → resvg (MPL-2.0) → raw RGBA → ffmpeg.
   KEEP. Add parallel frame pool (already), style registry, procedural components.
2. **Compile-time anime.js 5.0.1 (MIT)** — OPTIONAL, only for authoring complex
   spring/stagger timelines that are then **baked into schema keyframes**. Zero
   runtime dependency in the worker; no determinism risk. ~2–3 days.
3. **GSAP** — only if legal approves the Webflow clause; not required (anime.js
   covers the same need).
4. **sharp 0.35.6 (Apache-2.0)** — OPTIONAL post pass (bloom/grain/LUT) if a look
   cannot be expressed in SVG; adds a compositing stage after resvg. EXPERIMENT.
5. **No WebGL/3D** in the production worker. If true 3D is later required, use an
   **isolated Blender sidecar** (GPL implications) or `gl` with pinned
   software backend — both are separate architectural decisions, not this pipeline.

**UI:** Motion Primitives + `motion@15` (already integrated) for studio
micro-interactions only.

**Authoring intelligence:** adopt the _patterns_ (not code) from Lemo-Opuscar
(style-as-prompt contract + readcheck QA) and Video Shotcraft (shot cards + SFX
beat table). No vendoring.

---

## 6. Unified Creative Execution Architecture

```
AI Creative Director (exists)
  brief → style selection (NEW) → storyboard → production plan
        │
Creative Execution Planner (NEW, thin)
  storyboard → executable scene instructions per capability
  (kinetic type / chart / cards / particles / image / 3D?) + deterministic timeline
        │
Execution capabilities (native first)
  ├─ Motion graphics: native SVG + motion-kit components (NEW, from showcase)
  ├─ Kinetic typography + charts/diagrams: native (proven)
  ├─ Procedural FX: gradients, particles, glow (proven); optional sharp post
  ├─ Visual assets: existing image providers
  ├─ Audio: existing voice; + transcription/beats (NEXT)
  └─ 3D: optional sidecar (deferred; no production dependency)
        │
Unified Composition Engine (exists: video-core schema + compiler)
  timing, layers, keyframes, transitions, effects, fps, dimensions
        │
Render Worker (exists)
  frame pool → resvg → ffmpeg → upload; progress + cancellation
```

Mapping to the repository: the Director is `packages/director`; the plan/sequence
is its compile step; capabilities become `@imagineer/motion-kit` generators that
emit schema layers; the composition is `video-core`; the worker is
`services/render-worker`. No new backend.

---

## 7. Integration & migration plan

Phase A — **Style registry (next, highest value).**

- Add `visualStyle` to the brief (persisted already; additive, no migration):
  `kinetic | editorial | infographic | cinematic | tech | blueprint | product`.
- A registry maps each style → palette, typography scale, background treatment,
  easing set, transition set, and which motion-kit components to use.
- The Director selects/returns it; the compiler materialises it. Tests: each style
  compiles; snapshots of key frames.

Phase B — **`@imagineer/motion-kit` (native components).**

- Extract the showcase builders into a package: `glow`, `particles`, `grid`,
  `barChart`, `lineChart`, `statCard`, `cardStack`, `kineticWords`, `seeded`.
- Pure functions returning schema layers; validated by `compositionSchema`; no
  dependencies. The showcase scenes become regression fixtures.

Phase C — **Schema primitives (small, additive).**

- `counter` on text layers (`from`, `to`, `decimals`, `prefix`, `suffix`) —
  interpolated deterministically per frame.
- `skewX`/`skewY` on layer base for perspective cards.
- Optional `blend` (`normal|screen|multiply|overlay`) and `path` shape (`d`).
- Each with schema + renderer + tests; backward compatible.

Phase D — **QA gate (readcheck).**

- Deterministic checks on rendered frames: text inside safe areas, minimum
  on-screen duration per reading speed (Lemo-style: chars/15 english, chars/4.5 CJK
  seconds), contrast, no clipped layers. Run in CI on the showcase.

Phase E — **Audio intelligence.**

- Whisper transcription through the existing provider layer (OpenAI audio API),
  then ffmpeg beat/silence analysis for beat-synced cuts. No native toolchain.

Phase F — **Optional post FX / 3D.**

- `sharp` bloom/grain/LUT pass behind a feature flag; Blender sidecar only with a
  concrete product requirement and a GPL review.

Deployment impact: Phases A–D are code-only (no new runtime dependency beyond the
optional anime.js at build/authoring time); E needs a provider API; F adds a
native binary (sharp) or a separate container. No schema migrations are required
for A–B; C adds optional columns-free JSON fields.

---

## 8. Licensing & deployment risk assessment

| Item                                  | License                                      | Commercial                                         | Deployment risk                                 |
| ------------------------------------- | -------------------------------------------- | -------------------------------------------------- | ----------------------------------------------- |
| Native stack (resvg, ffmpeg)          | MPL-2.0 / LGPL-GPL depending on ffmpeg build | OK with standard ffmpeg build                      | Low; already deployed                           |
| anime.js                              | MIT                                          | OK                                                 | Low; compile-time only                          |
| GSAP                                  | Webflow Standard license                     | Free but prohibits competing visual builders       | Medium (legal review)                           |
| Motion Primitives                     | MIT                                          | OK                                                 | Low; UI only                                    |
| `motion`                              | MIT                                          | OK                                                 | Low; UI only, ~bundle cost                      |
| Three.js / PixiJS                     | MIT                                          | OK                                                 | High (browser/GPU, determinism)                 |
| @napi-rs/canvas / skia-canvas / sharp | MIT / Apache-2.0                             | OK                                                 | Medium (native binary size, another rasterizer) |
| Lemo-Opuscar styles                   | CC BY-NC 4.0                                 | **Not** for commercial embedding without a license | High; patterns only or license                  |
| Video Shotcraft code                  | Apache-2.0                                   | Code OK; **Remotion** license for larger companies | High (Chromium/Remotion)                        |
| Blender MCP                           | **GPL-3.0+**                                 | Copyleft                                           | High (GUI Blender, RCE surface)                 |
| Clip JS Copilot                       | MIT                                          | OK                                                 | High (RCE, unauthenticated, Remotion)           |

---

## 9. Implementation changes in this phase

1. **Eight proof scenes** (`packages/video-renderer/scripts/showcase/scenes.ts`)
   built only from existing primitives, plus `render.ts` (benchmark + stills +
   determinism) and a `showcase.test.ts`.
2. **Benchmark suite** with JSON results and a contact sheet committed under
   `docs/benchmarks/`.
3. **Performance finding applied to the showcase**: removed redundant large blurs
   (7–10× speedup on glow-heavy scenes); the reusable rule is documented for the
   Director compiler.
4. **No runtime dependency added. No schema or database change. No change to the
   production renderer or worker.** Existing functionality untouched.
5. Reproducible commands: `pnpm --filter @imagineer/video-renderer showcase`,
   `showcase:validate`, and the new tests.

---

## 10. Verification

- `pnpm --filter @imagineer/video-renderer typecheck` — clean (scripts included).
- `pnpm --filter @imagineer/video-renderer lint` — clean.
- `pnpm --filter @imagineer/video-renderer test` — **25/25 pass** (4 files),
  including all-scene validation, 30 s longform, and byte-identical frame
  determinism.
- Benchmark artifacts: `docs/benchmarks/scene-results.json`,
  `docs/benchmarks/contact-sheet.png`.
- No secrets, no new credentials, no infrastructure changes.

## 11. Known limitations

- Measurements are from a **2-core/4-thread laptop**; absolute times will differ
  on the production worker. Relative conclusions (blur cost, flat scaling, cold
  start) hold.
- The showcase is authoring code, not yet wired into the Director. Style selection
  and the motion-kit are the next implementation.
- 3D, blend modes, masks, arbitrary paths, extra fonts, counters, and audio
  intelligence remain unimplemented; each is designed above.
- The 30 s cinematic took ~99 s on this host; a production render worker with more
  cores and no dev load will be faster, and the blur rule reduces the worst cases.

## 12. Recommended next steps

1. Implement **Phase A style registry** + **Phase B motion-kit** (native, no deps).
2. Add the **counter** and **skew** primitives (small, additive).
3. Add the **QA readcheck gate** to CI using the showcase frames.
4. Add **Whisper transcription + beat analysis** for music-synced cuts.
5. Re-benchmark on the actual worker host; tune `RENDER_WORKERS`.
6. Only revisit 3D (Blender/three) with a concrete product requirement and a
   licensing/determinism review.
