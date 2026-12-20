# Third-Party Notices

Imagineer Labs incorporates or adapts the following open-source work.

## Three.js Cinematic Skill for Agents (adapted)

- **Project:** https://github.com/michaelheina/threejs-cinematic-skill-for-agents
- **Commit:** `97cabb3a2703d4793ac7ae94aba950fd8318267a`
- **Copyright:** © 2026 Michael Heina
- **Licence:** MIT
- **How used:** The Cinematic Scene Studio adapts the project’s cinematic direction skill, film-look/post-processing ideas, atmospheric/god-ray/cloud techniques, camera-language rules and reusable-world approach into an original Three.js runtime and structured scene-planning skill for Imagineer. No third-party source files are vendored; the runtime is original code built on Imagineer’s existing vendored Three.js.

MIT License (reference project):

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Three.js

Three.js 0.160.0 is vendored in `vendor/studio/three/` and embedded by `apps/web/src/lib/browser-studio/vendor/three-runtime.ts`. MIT License, © 2010–2023 three.js authors.

## PixiJS

PixiJS 7.4.3 (`pixi.js@7.4.3`, browser UMD build) is vendored in `vendor/studio/pixi/` and embedded by `apps/web/src/lib/browser-studio/vendor/pixi-runtime.ts`. MIT License, © 2013–2023 Mathew Groves, Chad Engler. See `vendor/studio/pixi/LICENSE`.

## Anime.js

Anime.js 5.1.0 (`animejs@5.1.0`, UMD build) is vendored in `vendor/studio/anime/` and embedded by `apps/web/src/lib/browser-studio/vendor/anime-runtime.ts`. MIT License, © 2025 Julian Garnier. See `vendor/studio/anime/LICENSE.md`.

## Not bundled

Remotion and Motion Canvas are not installed, bundled or wired into this repository. Their licences and runtime requirements are described in `docs/VIDEO_TOOLS.md` and `docs/MOTION_ENGINE_EVALUATION.md`.

## Other existing dependencies

Playwright (Apache-2.0), FFmpeg (LGPL/GPL depending on build), Supabase client (MIT), Zod (MIT), and the rest of the repository’s dependencies retain their own licences. No new third-party dependencies were added for Wave 1.5.

## Cinetic Studio (installed skill)

- **Project:** https://github.com/Leonxlnx/cinetic
- **Commit:** `ba59853731b5c1a8053fcdc979120f62921ce040`
- **Copyright:** © 2026 Leonxlnx
- **Licence:** MIT
- **How used:** The `cinetic-studio` skill is vendored under `.agents/skills/cinetic-studio/` (copy also at `.claude/skills/cinetic-studio/`) with its `SKILL.md`, scripts, references, assets and `LICENSE.txt`. The Imagineer Skill Library's built-in "Cinetic Studio Direction" technique adapts the skill's direction text into structured prompt guidance (no code is executed by the web app). A short local-environment note is appended to the installed `SKILL.md` so agents use the repository's `.venv-cinetic` interpreter.

## Batch 1 — Hermes Agent (installed tool, not vendored)

- **Project:** https://github.com/NousResearch/hermes-agent
- **Version / commit:** Hermes Agent 1.0.6 (`7350dfaa5d297deac53a7cc9c274d915e80b2bca`, 2026.9.24)
- **Copyright:** © 2025 Nous Research
- **Licence:** MIT
- **How used:** Installed into the gitignored `.tools/hermes` directory by `scripts/setup-batch1.sh` and invoked as an external Python agent from the production worker (`packages/agent-tools/python/hermes_runner.py` via Hermes's `AIAgent`). No Hermes source is vendored in this repository. The optional `mcp==2.3.0` extra is installed in the local venv. On macOS x86_64 the local install overrides upstream's `cryptography==50.0.2` pin to `48.0.1` because no macOS Intel wheel exists.

## Batch 1 — CLI-Anything (installed application harness, not vendored)

- **Project:** https://github.com/HKUDS/CLI-Anything
- **Version / commit:** commit `34f519533bc175d2fe287ab8316b0dd99bb9cc43`; `cli-anything-blender 1.0.0`
- **Licence:** Apache-2.0 for the repository; the Blender harness `setup.py` declares MIT (upstream metadata conflict, flagged for review); Blender itself is a separate GPL application.
- **How used:** Only the Blender harness is installed (into the gitignored `.venv-agent`) by `scripts/setup-batch1.sh` and invoked as a separate CLI process on the worker. No CLI-Anything or Blender source/binaries are vendored in this repository. The capability generates a bpy script with the harness's `render execute` and runs it with the system Blender binary (`blender --background --python`), the documented harness workflow.

## Batch 1 — Baku (external GPL tool, not installed here and not vendored)

- **Project:** https://github.com/anomalyco/baku
- **Version / commit:** Baku 0.7.5 (release v0.7.5, 2026-12-18); pinned commit `53e3b5366de39fbad6ed9853c594155b70382f23`
- **Licence:** **GPL-3.0-or-later** (the whole codebase, because Baku links Blender 5.3 in-process via `libbaku.so`).
- **How used:** Imagineer contains only its own adapter (`packages/agent-tools/src/baku.ts`, the bridge `baku_*` tools, and the optional MCP connector preset) which invokes a user-installed `ba` binary / `ba mcp` as a **separate process**. Baku binaries, `libbaku`, and Baku source are not vendored, linked, or redistributed by this repository. Baku is not installed on macOS Intel (no build exists). If a deployment bundles Baku in a worker image, GPL-3.0-or-later distribution obligations apply to that image.

## Batch 2 — Explainer Video (vendored runtime + 132 styles + minimal three.js)

- **Project:** https://github.com/doorlessai/explainer-video
- **Commit:** `47369c4ae24036b039a5edf14ee260b03a516355`
- **Copyright:** © 2026 Crazy Mei
- **Licence:** MIT — full text: `apps/web/vendor/batch2/explainer-video/LICENSE`
- **How used:** The deterministic runtime (`core/runtime/*.js`), all 132 style templates (`styles/*/style.json`, `STYLE.md`, `demo/index.html`) and a minimal `three` 0.170.0 runtime (MIT, `build/three.module.js` plus `RoundedBoxGeometry`, `BufferGeometryUtils`, `MarchingCubes`) are vendored under `apps/web/vendor/batch2/explainer-video`. The browser-renderer worker serves them over loopback HTTP for the duration of one job and drives the demos' native `window.seekTo(seconds)` capture protocol; the `/explainer` gallery previews them through a same-origin allowlisted route. Upstream files are otherwise unchanged. Not vendored: the upstream Playwright CLI renderer, MCP server, gallery scripts, docs/README assets and generated output media. See `vendor/batch2/NOTICE.md`.

## Batch 2 — Rigby2D (vendored CLI/core/MCP source)

- **Project:** https://github.com/jaisurya-dev-art/rigby2d
- **Commit:** `d073a787bac5f4545b0e7baf3172d0ae1a1256b7` (v0.6.2)
- **Copyright:** © 2026 jaisurya-dev-art
- **Licence:** MIT OR Apache-2.0 — full texts: `vendor/batch2/rigby2d/LICENSE-MIT`, `vendor/batch2/rigby2d/LICENSE-APACHE`
- **How used:** `bin/`, `src/cli`, `src/core`, `src/mcp`, `src/editor`, `src/webgl` and `src/splash` are vendored under `vendor/batch2/rigby2d` and driven as an isolated CLI subprocess by `packages/agent-tools/src/rigby2d.ts` (capability `rigby2d.animate`, bridge tools `rigby2d_*`, optional Rigby2D MCP connector preset). **Demo content is not vendored or used:** the NILA/Rigbytron characters, scene demo, Mammoth and exported demo skeletons/atlases are licensed separately under `vendor/batch2/rigby2d/DEMO-LICENSE.md` and may not be used in products; the capability's generated character ("Nova") is original code. The Tauri desktop shell, website, tests and game runtimes are not included. See `vendor/batch2/NOTICE.md`.
