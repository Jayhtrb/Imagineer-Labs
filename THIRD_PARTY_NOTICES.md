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

Three.js 0.160.0 is vendored in `apps/web/src/lib/browser-studio/vendor/three-runtime.ts` (and its licence/source under the repository’s existing vendor artefacts). MIT License, © 2010–2023 three.js authors.

## Other existing dependencies

Playwright (Apache-2.0), FFmpeg (LGPL/GPL depending on build), Supabase client (MIT), Zod (MIT), and the rest of the repository’s dependencies retain their own licences. No new third-party dependencies were added for Wave 1.5.
