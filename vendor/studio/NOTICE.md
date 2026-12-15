# Vendor notice — Browser Studio in-page runtimes

These third-party runtimes are bundled into Browser Studio HTML documents by
`apps/web/src/lib/browser-studio/html.ts` when a scene requests the matching
package in `spec.packages`. No new npm dependency is added to any workspace
`package.json`; everything is vendored here and generated into TS string modules.

| Package | Version | License | Vendored source | Built artifact | Generated module |
| --- | --- | --- | --- | --- | --- |
| Three.js | 0.160.0 (`three@0.160.0`) | MIT | `vendor/studio/three/three.module.min.js` (sha256 `3e690ac7…f69ba6`) | `vendor/studio/three/three.global.min.js` (IIFE, global `THREE`) | `apps/web/src/lib/browser-studio/vendor/three-runtime.ts` (`THREE_RUNTIME_JS`) |
| React + ReactDOM | 19.3.1 (workspace `node_modules`) | MIT | `react@19.3.1`, `react-dom@19.3.1` installed in the pnpm store | `vendor/studio/react/react-runtime.global.js` (IIFE, `window.React`, `window.ReactDOM`) | `apps/web/src/lib/browser-studio/vendor/react-runtime.ts` (`REACT_RUNTIME_JS`) |
| GSAP | 3.15.0 | GreenSock standard license | Reused from `vendor/wave1/gsap` | — | Imported as `GSAP_JS` from `apps/web/src/lib/production/creative-engines/vendor/gsap-runtime.ts` (not duplicated here) |

## Three.js

- Source: npm tarball `three-0.160.0.tgz` (`build/three.module.min.js`), licence
  `vendor/studio/three/LICENSE`, package metadata `vendor/studio/three/package.json`.
- The upstream UMD `build/three.min.js` is deprecated with r150+ and logs a
  deprecation warning; we bundle the official ES module build into an IIFE with
  the workspace's esbuild so it exposes a normal global `THREE` without warnings.
- Not modified. Only bundled (esbuild minify, legal comments kept).
- Chosen because it is the last widely supported classic Three.js line with
  `WebGLRenderer`, `IcosahedronGeometry`, `TorusGeometry`, `GridHelper`, etc. and
  works from a classic inline script (no `import`/`export` at runtime).

## React / ReactDOM

- Source: the React 19.3.1 and ReactDOM 19.3.1 packages already installed in this
  repository (`apps/web/node_modules/react`, `react-dom`).
- Bundled by `scripts/studio/build-runtimes.mjs` from
  `scripts/studio/react-entry.js` with `process.env.NODE_ENV` defined as
  `"production"`, minified, into `vendor/studio/react/react-runtime.global.js`.
- Exposes `window.React` (hooks, `createElement`, `Fragment`, …) and
  `window.ReactDOM` (`createRoot`, `flushSync`, `createPortal`, …). Scene code
  uses `React.createElement` (no JSX) and renders synchronously inside
  `STUDIO.onFrame` with `ReactDOM.flushSync`.
- License files: `vendor/studio/react/LICENSE-react`, `LICENSE-react-dom`.

## Rebuild

```bash
node scripts/studio/build-runtimes.mjs
```

The Three.js source must already be present under `vendor/studio/three/`. The
script needs no network access. Do not edit the generated TS modules by hand.
