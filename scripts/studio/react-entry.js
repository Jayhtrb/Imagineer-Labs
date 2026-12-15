// Browser entry for the vendored React runtime (bundled by build-runtimes.mjs).
// Exposes the production React + ReactDOM APIs used by Browser Studio scenes:
//   window.React    — hooks, createElement, Fragment, ...
//   window.ReactDOM — createRoot, flushSync, createPortal, ...
// User scene code is plain JS (no JSX) and renders synchronously inside
// STUDIO.onFrame with ReactDOM.flushSync(() => root.render(...)).
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";

window.React = React;
window.ReactDOM = Object.assign({}, ReactDOM, ReactDOMClient);
