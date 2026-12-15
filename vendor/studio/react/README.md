# React 19.3.1 + ReactDOM 19.3.1 (MIT)

Bundled for Browser Studio (`packages: ["react"]` scenes) from the React and
ReactDOM packages already installed in this repository. No new dependency is
added.

- `react-runtime.global.js` — generated IIFE. It sets:
  - `window.React` — the React namespace (hooks, `createElement`, `Fragment`, …)
  - `window.ReactDOM` — `react-dom` + `react-dom/client` exports merged:
    `createRoot`, `hydrateRoot`, `flushSync`, `createPortal`, …
- `LICENSE-react`, `LICENSE-react-dom` — upstream MIT licences.
- Entry source: `scripts/studio/react-entry.js`.
- Built by `scripts/studio/build-runtimes.mjs` with the workspace esbuild
  (`process.env.NODE_ENV` = `"production"`, minified, `target: es2020`).

Scene usage (plain JS, no JSX):

```js
var root = ReactDOM.createRoot(document.getElementById("app"));
STUDIO.onFrame(function (seconds, progress) {
  ReactDOM.flushSync(function () {
    root.render(React.createElement(App, { progress: progress }));
  });
});
```

Rebuild:

```bash
node scripts/studio/build-runtimes.mjs
```
