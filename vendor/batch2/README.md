# Batch 2 vendored engines

Pinned third-party engines for Batch 2. See `NOTICE.md` for licences and attribution.

| Directory | Source | Commit | License | Vendored subset |
| --- | --- | --- | --- | --- |
| `apps/web/vendor/batch2/explainer-video/` | https://github.com/doorlessai/explainer-video | `47369c4ae24036b039a5edf14ee260b03a516355` | MIT — © 2026 Crazy Mei | `core/runtime/*.js`, all 132 `styles/*` (`style.json`, `STYLE.md`, `demo/index.html`) and the minimal `three` 0.170.0 runtime used by the demos (`build/three.module.js` + three `examples/jsm` modules). Not vendored: Playwright renderer/CLI, MCP server, gallery scripts, `node_modules` other than the three files above. |
| `rigby2d/` | https://github.com/jaisurya-dev-art/rigby2d | `d073a787bac5f4545b0e7baf3172d0ae1a1256b7` | MIT OR Apache-2.0 — © 2026 jaisurya-dev-art | `bin/`, `src/cli`, `src/core`, `src/mcp`, `src/editor`, `src/webgl`. **Demo content (NILA / Rigbytron, scene demo, Mammoth) is NOT vendored** — it is under `branding/DEMO-LICENSE.md` and may not be used in products. `src/splash` (community/Mammoth splash art), the editor demo-source modules (`demos.js`, `demo-sources-*.js`, `demoui.js`), `whatsnew` media, the Tauri desktop shell, website, tests and game runtimes are not vendored. |

## Explainer Video runtime notes

- Style demos are self-contained ES-module documents using `ExplainerStage` from
  `/core/runtime/stage.js`; they read `window.READY`, `window.seekTo(t)`, `window.DUR` and
  `window.EXPLAINER_META` in capture mode (`?capture=1&aspect=16:9|9:16`).
- The browser renderer worker serves this directory over loopback HTTP (never a CDN or
  GitHub Pages) for the duration of one render job and drives `window.seekTo(frame / fps)`.
- `node_modules/three` contains only the files the 132 demos import. Re-vendor with
  `scripts/batch2/vendor-engines.sh` (requires network/registry access).

## Rigby2D runtime notes

- The CLI (`node bin/rigby.js <command>`) runs from vendored source; it needs no npm
  install for project inspection, rigging edits, validation, `.rigby` conversion and
  sprite-sheet/skeleton exports.
- `rigby render` (GPU video/WebM/GIF) additionally needs Playwright Chromium and an
  available GPU or `--allow-software`. The capability produces sprite sheets (frames +
  atlas JSON) and skeleton exports on any host, and full video when the renderer is
  available.
