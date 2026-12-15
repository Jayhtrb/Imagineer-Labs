# Third-party notices — Capability Expansion Wave 1

This project includes or depends on the following third-party works. They are
not covered by the project's own license; each retains its own terms.

## Huashu Art Motion
- Source: https://github.com/alchaincyf/huashu-art-motion (commit `ca7faa69ef7fd4e811a097ed4363d04810767157`, v1.3.2)
- License: MIT — Copyright (c) 2026 alchaincyf (花叔 · 花生). Full text: `vendor/wave1/huashu/LICENSE`.
- Vendored subset: Canvas runtime libraries, selected grammar modules, `clip.js`, selected fonts.
- Fonts: SIL Open Font License 1.1 (OFL). See `vendor/wave1/huashu/fonts/LICENSES.md` and `vendor/wave1/huashu/fonts/OFL.txt`. The WOFF files are unmodified selections from the upstream repository.
- Changes by Imagineer Labs: `clip.js` grammar loading was patched to use pre-registered inline grammars instead of synchronous XHR/eval; `fonts.js` was replaced by an inline data-URI font map; a frame-driving adapter was added.
- Not vendored: Python tooling, showcase/gallery images, reference films, Three.js.

## Papercraft
- Source: https://github.com/xikhar/papercraft (commit `30e9aaff8aa244e2237f3ea8921952dcd2e8cda8`)
- License: MIT — Copyright (c) 2026 Shikhar. Full text: `vendor/wave1/papercraft/LICENSE`.
- Vendored subset: Papercraft 2D kit (`paperkit-2d.js`, `paper-motion.js`, `paper-sound.js`) and `harness-2d.js`.
- Changes by Imagineer Labs: original scene adapter (`scripts/wave1/papercraft-entry.js`) written against the kit; example scenes/gallery/3D assets are not redistributed.

## Line Art Animation
- Source: https://github.com/JDhruv14/line-art-animation (commit `f9be468823ce9efa763be038dca1a90077d2404e`)
- License: MIT — Copyright (c) 2026 JDhruv14. Full text: `vendor/wave1/lineart/LICENSE`.
- Vendored subset: `ink.ts`, `gait.ts`, `motion.ts`, `daynight.ts`.
- Changes by Imagineer Labs: original SVG scene adapter (`scripts/wave1/lineart-entry.ts`); plugin manifests, MCP server and example media are not redistributed.

## HyperFrames
- Source: https://github.com/heygen-com/hyperframes (commit `87fa1cb5518dad5f6ddab35e943402455e7c5de7`, Apache-2.0)
- License: Apache License 2.0 — full text: `vendor/wave1/hyperframes/LICENSE`; upstream credits: `vendor/wave1/hyperframes/CREDITS.md`.
- Distribution: official `hyperframes` npm package (pinned 0.10.44) installed in `services/browser-renderer` and invoked as an isolated CLI subprocess. No HyperFrames source is vendored into the app.

## GSAP
- Source: gsap npm 3.15.0 (`dist/gsap.min.js`)
- License: GSAP Standard "No Charge" license, https://gsap.com/standard-license (declared in `vendor/wave1/gsap/package.json`).
- Use: inlined into generated HyperFrames compositions (self-contained HTML).
