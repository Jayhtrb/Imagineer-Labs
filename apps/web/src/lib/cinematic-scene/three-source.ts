/**
 * Browser Studio file bundle for the Three.js cinematic engine.
 *
 * `html`/`css`/`js` are stored per version as the editable source of the scene.
 * Three.js itself is NOT embedded here; the engine declares the "three"
 * package and buildBrowserStudioHtml injects the vendored runtime. All motion
 * is a pure function of scene time, so the existing browser renderer can
 * deterministically seek, screenshot and encode the scene to H.264.
 */
import { THREE_CINEMATIC_RUNTIME_JS } from "./runtime-source";

const HTML = [
  '<canvas id="cine-canvas" aria-hidden="true"></canvas>',
  '<div id="cine-overlay">',
  '  <div id="cine-title-wrap">',
  '    <div id="cine-kicker"></div>',
  '    <div id="cine-rule"></div>',
  '    <h1 id="cine-title"></h1>',
  '    <p id="cine-subtitle"></p>',
  "  </div>",
  "</div>",
  '<div id="cine-credit">IMAGINEER LABS · CINEMATIC SCENE STUDIO</div>',
].join("\n");

const CSS = [
  "html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#05070d;color:#fff}",
  "#cine-canvas{position:fixed;inset:0;width:100vw;height:100vh;display:block}",
  "#cine-overlay{position:fixed;inset:0;pointer-events:none;display:flex;align-items:flex-end;justify-content:flex-start;z-index:3;color:#fff;font-family:'Avenir Next','Helvetica Neue',Helvetica,Arial,sans-serif}",
  "#cine-overlay::before{content:'';position:absolute;inset:0;background:linear-gradient(to top,rgba(2,4,10,.86) 0%,rgba(2,4,10,.36) 28%,rgba(2,4,10,0) 58%)}",
  "#cine-title-wrap{position:relative;z-index:2;padding:0 6.5vw 8.5vh;max-width:94vw}",
  "#cine-kicker{font-size:clamp(9px,1.05vw,15px);font-weight:600;letter-spacing:.36em;text-transform:uppercase;color:rgba(255,255,255,.84);opacity:0;transform:translateY(10px);line-height:1.4}",
  "#cine-rule{width:clamp(34px,4vw,64px);height:2px;margin-top:clamp(10px,1.4vw,18px);background:rgba(255,255,255,.78);opacity:0}",
  "#cine-title{font-family:'Iowan Old Style','Palatino Linotype',Palatino,'Book Antiqua',Georgia,serif;font-weight:500;font-size:clamp(38px,6.2vw,104px);line-height:.98;letter-spacing:-.022em;margin:clamp(10px,1.5vw,22px) 0 0;max-width:76vw;text-shadow:0 2px 44px rgba(0,0,0,.48);opacity:0}",
  "#cine-subtitle{font-size:clamp(13px,1.45vw,21px);line-height:1.5;font-weight:500;color:rgba(242,240,234,.86);margin:clamp(12px,1.6vw,22px) 0 0;max-width:58vw;opacity:0;text-shadow:0 1px 22px rgba(0,0,0,.55)}",
  "#cine-credit{position:fixed;right:3vw;bottom:4.2vh;z-index:2;font-family:'Avenir Next','Helvetica Neue',Helvetica,Arial,sans-serif;font-size:clamp(8px,.78vw,11px);letter-spacing:.34em;text-transform:uppercase;color:rgba(255,255,255,.56);opacity:.42;text-align:right}",
  "html[data-orientation='portrait'] #cine-title-wrap{padding:0 8vw 10vh}",
  "html[data-orientation='portrait'] #cine-title{font-size:clamp(38px,10.5vw,92px);max-width:88vw}",
  "html[data-orientation='portrait'] #cine-subtitle{max-width:78vw;font-size:clamp(14px,3.4vw,22px)}",
  "html[data-orientation='portrait'] #cine-credit{right:8vw;bottom:5.5vh}",
  "html[data-orientation='portrait'] #cine-kicker{font-size:clamp(9px,2.4vw,15px)}",
].join("\n");

export const THREE_CINEMATIC_FILES = { html: HTML, css: CSS, js: THREE_CINEMATIC_RUNTIME_JS };
export const THREE_CINEMATIC_PACKAGES = ["three"] as const;
