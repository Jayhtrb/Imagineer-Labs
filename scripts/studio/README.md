# Browser Studio build & verification scripts

| Script                | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build-runtimes.mjs`  | Bundles vendored Three.js (`vendor/studio/three`) and workspace React (`react` + `react-dom`) into the browser IIFEs embedded by the Studio HTML builder, and serializes the vendored PixiJS (`vendor/studio/pixi`) and Anime.js (`vendor/studio/anime`) browser UMD builds; writes `vendor/studio/{three,react,pixi,anime}/*.global.*` and `apps/web/src/lib/browser-studio/vendor/{three,react,pixi,anime}-runtime.ts`. No network needed. |
| `build-templates.mjs` | Generates `apps/web/src/lib/browser-studio/templates.ts` from the authored template assets in `scripts/studio/templates/<id>/`.                                                                                                                                                                                                                                                                                                              |
| `smoke-browser.mts`   | Manual headless-Chromium integration harness for all 8 templates + runtime contracts (React, GSAP, CSS animation seeking, error routing, WebGL fallback, preview mode, alt sizes/durations). Not part of the unit test suite.                                                                                                                                                                                                                |
| `react-entry.js`      | Browser entry for the React runtime bundle (`window.React`, `window.ReactDOM`).                                                                                                                                                                                                                                                                                                                                                              |

## Rebuilding

```bash
node scripts/studio/build-runtimes.mjs     # only needed when vendor/ or React versions change
node scripts/studio/build-templates.mjs    # after editing template.html/css/js or meta.json
```

`build-runtimes.mjs` was run once to produce the committed generated modules;
`build-templates.mjs` must be run after any template edit (the generated
`templates.ts` is committed). `STUDIO_TEMPLATES_PARTIAL=1` allows building with
only the template directories that exist (development convenience; a normal
build requires all eight).

## Template authoring

Each template lives in `scripts/studio/templates/<id>/`:

- `meta.json` — `id`, `name`, `description`, `category`, `defaultDurationSeconds`,
  `packages`, `defaultTitle`, `defaultSubtitle`, `defaultData` (embedded content
  defaults).
- `template.html` — body markup snippet only (no document wrapper, no scripts,
  no external URLs).
- `template.css` — scene CSS (inlined after the runtime; no `@import`).
- `template.js` — classic inline script. It must contain the token
  `__STUDIO_DEFAULTS__` exactly once, used as:
  ```js
  var DEFAULTS = __STUDIO_DEFAULTS__; // { title, subtitle, data }
  var DATA = Object.assign({}, DEFAULTS.data || {}, (S.spec && S.spec.data) || {});
  var TITLE = (S.spec && S.spec.title) || DEFAULTS.title;
  ```
  `build(input)` replaces the token with the build-time defaults
  (`meta.defaultTitle/defaultSubtitle/defaultData` merged with `input`), so the
  HTML builder's runtime spec (`STUDIO.spec.title/subtitle/data`) still wins.

Rules enforced by the build script and the HTML builder: no `http(s)://` or
protocol-relative URLs, no `<script src>`, no `<link>`, no `@import`, no
`import`/`export`, and no ES-module syntax. Template copy must be set via
`textContent` (never injected as raw HTML) so AI/user content stays inert.

## Adding a template

1. Create `scripts/studio/templates/<id>/` with the four files above.
2. Add `<id>` to `ORDER` in `build-templates.mjs` and, if it is new, update the
   `EXPECTED_IDS`/`EXPECTED_PACKAGES` tables in
   `apps/web/src/lib/browser-studio/templates.test.ts`.
3. Run `node scripts/studio/build-templates.mjs` and the Studio tests.

## Smoke harness

```bash
# local macOS / CI sandbox (single-process Chromium for sandboxed launches)
BROWSER_RENDER_SINGLE_PROCESS=1 apps/web/node_modules/.bin/tsx scripts/studio/smoke-browser.mts

# production-like environment: use Chromium from CHROMIUM_PATH / STUDIO_CHROME and normal launch
CHROMIUM_PATH=/path/to/chrome apps/web/node_modules/.bin/tsx scripts/studio/smoke-browser.mts
```

Outputs screenshots + `report.json` to `STUDIO_SMOKE_OUT` (default
`/tmp/studio-smoke`). It reuses the browser-renderer's own `launchIsolatedBrowser`
and `openScenePage` helpers, so it exercises the same network-blocked sandbox as
the production worker. Set `BROWSER_RENDER_SINGLE_PROCESS=0` to disable the
single-process launch.
