# Third-party notices — Batch 2

This project includes the following third-party works. They are not covered by the
project's own license; each retains its own terms.

## Explainer Video

- Source: https://github.com/doorlessai/explainer-video (commit `47369c4ae24036b039a5edf14ee260b03a516355`)
- License: MIT — Copyright (c) 2026 Crazy Mei. Full text: `apps/web/vendor/batch2/explainer-video/LICENSE`.
- Vendored subset: deterministic runtime (`core/runtime`), 132 style templates
  (`styles/*/style.json`, `STYLE.md`, `demo/index.html`).
- Changes by Imagineer Labs: the style demos are served unchanged from a loopback HTTP
  server inside the browser-renderer worker and driven through their native
  `window.seekTo(seconds)` capture protocol. The app's `/explainer` gallery reads the
  style metadata and previews the demo through an allowlisted same-origin route.
- Not vendored: the upstream Playwright CLI renderer, MCP server, gallery build scripts,
  docs site, README assets and example output videos.

## three.js (bundled with Explainer Video demos)

- Source: npm `three@0.170.0`
- License: MIT — Copyright © 2010-2024 three.js authors. Full text:
  `apps/web/vendor/batch2/explainer-video/node_modules/three/LICENSE`.
- Vendored subset: `build/three.module.js` plus the three `examples/jsm` modules the style
  demos import (`geometries/RoundedBoxGeometry.js`, `utils/BufferGeometryUtils.js`,
  `objects/MarchingCubes.js`). Unused exports/files are not vendored.

## Rigby2D

- Source: https://github.com/jaisurya-dev-art/rigby2d (commit `d073a787bac5f4545b0e7baf3172d0ae1a1256b7`)
- License: MIT OR Apache-2.0 — Copyright (c) 2026 jaisurya-dev-art. Full texts:
  `rigby2d/LICENSE-MIT`, `rigby2d/LICENSE-APACHE`.
- Vendored subset: `bin/`, `src/cli`, `src/core`, `src/mcp`, `src/editor`, `src/webgl`.
  `src/splash` (community/Mammoth splash art) and the editor demo-source modules
  (`demos.js`, `demo-sources-*.js`, `demoui.js`) are excluded.
- Not vendored: the Rigby2D demo content (NILA / Rigbytron characters, scene demo,
  Mammoth, exported demo skeletons/atlases). That content is licensed separately under
  `rigby2d/DEMO-LICENSE.md` and is not distributed with Imagineer Labs. The Tauri
  desktop shell, website, tests and game runtimes are not included.
- Changes by Imagineer Labs: none to the vendored source. The capability adapter drives
  the official CLI/MCP tool surface and imports no editor UI code.
