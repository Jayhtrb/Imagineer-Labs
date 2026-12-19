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
