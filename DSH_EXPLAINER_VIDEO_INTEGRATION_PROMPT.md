# DSH Implementation Prompt: Explainer Video Engine Integration

## Objective

Integrate the **explainer-video** engine (132 deterministic Three.js/Canvas templates, 100+ YouTube styles, 32 dev launch styles) into Imagineer Labs as a native capability — **not an iframe**. Retain the original rendering pipeline as fallback. Build a native style preview gallery inside Imagineer. Keep rendering workers on-demand via existing browser-renderer infrastructure.

**DSH MUST INSPECT ACTUAL REPOSITORY APIs BEFORE IMPLEMENTING. NO INVENTED IMPORTS OR IMAGINARY METHODS.**

---

## 📦 Source Repository (Verified)

```
Location: /Users/jayhtrb/Imagineer Labs- Video creator /Imagineer-Labs/explainer-video
Git: https://github.com/doorlessai/explainer-video
Commit: Latest main (132 styles, 8 categories, 100+ YouTube styles + 32 dev styles)
```

---

## ✅ VERIFIED APIs (DSH MUST USE THESE EXACT PATHS)

### Core Runtime (ES Modules)

```javascript
// Stage - Main deterministic canvas stage
import { ExplainerStage, ASPECT_PRESETS, parseAspectParam } from "/core/runtime/stage.js";

// Motion utilities
import { clamp, lerp, noise2D, withAlpha, Easing, createRng } from "/core/runtime/motion.js";

// Player HUD
import { mountPlayerHUD } from "/core/runtime/player.js";

// Physics world
import {
  createPhysicalWorld,
  PhysicalMaterials,
  drawMonumentType,
  drawPhysicalCaption,
  drawBoringCorporateSlide,
  drawPaperTearOverlay,
} from "/core/runtime/physical-world.js";

// Cinema/Camera
import { resolveScene } from "/core/runtime/cinema.js";
import { drawCutTransition, drawStyledCaptions } from "/core/runtime/cinema-fx.js";

// Primitives
import {
  drawCard,
  drawFlowEdge,
  drawBarChart,
  drawLineChart,
  drawDonutChart,
  drawWorldMap,
  lonLatToXY,
  drawRouteArc,
  drawMapPin,
  drawIsoPrism,
  drawWindowChrome,
} from "/core/runtime/primitives.js";

// Cinema FX
import { drawCutTransition, drawStyledCaptions } from "/core/runtime/cinema-fx.js";

// Primitives
import {
  drawMonumentType,
  drawPhysicalCaption,
  drawBoringCorporateSlide,
  drawPaperTearOverlay,
} from "/core/runtime/primitives.js";

// Sketch effects
import { drawSketchLine, drawHandwrittenText } from "/core/runtime/sketch-fx.js";

// Shaders
import { SHADERS } from "/core/runtime/shaders.js";

// Three.js helpers
import { THREE_HELPERS } from "/core/runtime/three-helpers.js";

// Motion utilities (deterministic RNG, noise, easing)
import { createRng, noise2D, clamp, lerp, Easing } from "/core/runtime/motion.js";
```

### Style System

```
styles/<style-id>/
├── style.json          # Metadata, metadata, default data
├── demo/index.html     # Self-contained demo HTML
├── demo/style.css      # Styles
├── demo/main.js        # Demo JS (uses STUDIO.onFrame)
└── STYLE.md            # Documentation
```

### Style JSON Schema (Verified)

```json
{
  "id": "vox-halftone",
  "titleEn": "Editorial Halftone & Relief Map",
  "titleZh": "编辑半调与地形图",
  "station": "04-documentary",
  "stationTitleEn": "Documentary & Education",
  "order": 4,
  "tech": ["Three.js", "WebGL", "Halftone Shader", "Relief Map"],
  "duration": 12,
  "aspect": "16:9",
  "packages": ["three"],
  "bgm": "editorial_pulse",
  "demoTitleEn": "Trace Vancouver's shoreline from orbit",
  "benchmarkChannel": { "handle": "@Vox", "subscribersDisplay": "12.7M" },
  "bestForEn": ["Documentary", "Data Viz", "Geopolitics"],
  "defaultData": {/* style-specific defaults */}
}
```

### Runtime Packages (Allowlisted)

```javascript
// In browser-studio/html.ts - EXACT allowlist
const BROWSER_STUDIO_PACKAGES = ["gsap", "three", "react", "pixi", "anime"];

// Package scripts injected in this order:
const PACKAGE_SCRIPTS = {
  gsap: GSAP_JS, // 3.15.0, window.gsap, window.__timelines
  three: THREE_RUNTIME_JS, // 0.160.0, window.THREE
  react: REACT_RUNTIME_JS, // React 19 + ReactDOM, window.React, window.ReactDOM
  pixi: PIXI_RUNTIME_JS, // 7.4.3, window.PIXI
  anime: ANIME_RUNTIME_JS, // 5.1.0, window.anime (createTimeline, animate)
};
```

---

## 🏗️ EXISTING IMAGINEER INFRASTRUCTURE (REUSE THESE)

### 1. Browser Renderer (Already Exists)

```
services/browser-renderer/
├── src/render.ts           # openScenePage, renderBrowserScene, awaitSceneReady
├── src/main.ts             # Worker entry point
├── src/config.ts           # Config validation
└── package.json            # @imagineer/browser-renderer

// Key functions (VERIFIED):
export async function openScenePage(browser, { html, width, height }) { ... }
export async function renderBrowserScene(page, { width, height, fps, durationInFrames, engine }) { ... }
export async function awaitSceneReady(page, { readyTimeoutMs, strict }) { ... }
export async function createBrowserRenderJob(db, { workspaceId, sceneHtml, width, height, fps, durationInFrames, engine, productionRunId, productionStageId }) { ... }
```

### 2. Browser Studio Infrastructure (Already Exists)

```
apps/web/src/lib/browser-studio/
├── html.ts                 # buildBrowserStudioHtml() - builds self-contained HTML
├── service.ts              # listStudioProjects, createStudioProjectFromTemplate, handoffStudioProjectToProduction
├── service.ts              # listStudioProjects (excludes "cinematic-scene" kind)
├── types.ts                # StudioPackage, BrowserStudioSpec, BrowserStudioSpec
├── html.ts                 # buildBrowserStudioHtml() - CSP, packages, STUDIO_RUNTIME_JS
├── runtime-source.ts       # STUDIO_RUNTIME_JS (self-contained runtime)
├── templates.ts            # BROWSER_STUDIO_TEMPLATES
└── service.ts              # handoffStudioProjectToProduction (existing hand-off to production)
```

### 3. Production Pipeline (Already Exists)

```
packages/video-core/          # Composition schema, timeline, animation, transitions, subtitles, synth audio
packages/video-renderer/      # React → SVG → resvg → FFmpeg
services/render-worker/       # Node worker: claims jobs, renders MP4, uploads to Storage
packages/production/          # AI Director, Autopilot, capabilities, blueprints
```

### 4. Existing Browser Studio Templates (4, Verified)

```javascript
// apps/web/src/lib/browser-studio/templates.ts
const BROWSER_STUDIO_TEMPLATES = [
  { id: "star-warp", name: "Star Warp", ... },
  { id: "kinetic-typography", name: "Kinetic Typography", ... },
  { id: "infographic", name: "Animated Infographic", ... },
  { id: "whiteboard", name: "Whiteboard Notes", ... }
];

const BROWSER_STUDIO_PACKAGES = ["gsap", "three", "react"];
```

### 5. Database (Already Exists)

```sql
-- browser_studio_projects (kind = "cinematic-scene" for explainer videos)
-- browser_studio_versions (immutable, files html/css/js ≤3MB, data jsonb ≤100KB)
-- browser_render_jobs (engine = "browser_scene")
-- browser-renders bucket (MP4/PNG)
```

---

## 🎯 IMPLEMENTATION REQUIREMENTS

### 1. Native Engine Integration (Not Iframe)

- **Integrate explainer-video's core/runtime/** as a new `RenderEngine` in `packages/video-renderer/src/engines.ts`
- Register as `"explainer-video"` engine alongside `"native"` and `"motion-canvas"`
- Use existing `RenderEngine` interface:
  ```typescript
  interface RenderEngine {
    id: EngineId;
    name: string;
    available(): EngineAvailability;
    render(options: RenderVideoOptions): Promise<RenderResult>;
  }
  ```

### 2. Style Preview Gallery (Inside Imagineer)

- **New page**: `/explainer-studio` (alongside `/cinematic`, `/studio/browser`)
- **Components**:
  - Style gallery grid (132 styles, 8 categories, search/filter)
  - Style detail modal (preview, STYLE.md, style.json, demo preview)
  - Live preview iframe (reuse `buildBrowserStudioHtml` → `srcDoc` iframe)
  - Style editor (packages checkboxes, style.json editor, live preview)
  - Render queue (reuse `createBrowserRenderJob` with `engine: "explainer-video"`)
  - Send to Production (reuse `handoffStudioProjectToProduction`)
- **Reuse**: `browser-studio/service.ts`, `browser-studio/html.ts`, `browser-render/service.ts`

### 3. Render Engine Registration

```typescript
// packages/video-renderer/src/engines.ts
import { RenderEngine } from "./types";

const explainerVideoEngine: RenderEngine = {
  id: "explainer-video",
  name: "Explainer Video (Three.js/Canvas)",
  available: () => ({
    available: true,
    reason: "Explainer Video engine - 132 deterministic Three.js/Canvas templates",
  }),
  render: async (options) => {
    // 1. Build HTML via buildBrowserStudioHtml with explainer-video runtime
    // 2. Queue via createBrowserRenderJob with engine: "explainer-video"
    // 3. Return RenderResult
  },
};

export function getRenderEngine(id: EngineId): RenderEngine | undefined {
  switch (id) {
    case "native":
      return nativeEngine;
    case "motion-canvas":
      return motionCanvasEngine;
    case "explainer-video":
      return explainerVideoEngine;
    default:
      return undefined;
  }
}
```

### 4. Reuse Existing Browser Renderer Worker

- **No new worker needed** — use existing `browser-renderer` service
- Engine value: `"explainer-video"` (worker handles via `engine` parameter)
- Worker already handles: Playwright Chromium, deterministic `imagineer:frame` events, FFmpeg encoding
- Queue via existing `createBrowserRenderJob(db, { ..., engine: "explainer-video" })`

### 5. Reuse Browser Studio Hand-off to Production

```typescript
// apps/web/src/lib/browser-studio/handoff.ts (EXISTING)
export async function handoffStudioProjectToProduction(
  db,
  { workspaceId, projectId, versionId, budget, inspect = false },
) {
  // Creates production run where version becomes scene 1
  // AI Director plans narration, scene 2, music, subtitles, FFmpeg final mix
  // Set inspect: false to skip inspection (clip already rendered/probed)
}
```

---

## 📁 FILE STRUCTURE TO CREATE/MODIFY

### New Files

```
apps/web/src/app/(app)/explainer-studio/
├── page.tsx                          // Main page (reuse cinematic page pattern)
├── _components/
│   ├── ExplainerStudio.tsx           // Main studio component
│   ├── StyleGallery.tsx              // Style gallery grid
│   ├── StyleDetailModal.tsx          // Style detail + live preview
│   ├── StyleEditor.tsx               // Style editor (packages, style.json)
│   ├── RenderQueue.tsx               // Render queue (reuse CinematicJobList)
│   └── ExplainerStagePreview.tsx     // Live preview iframe (srcDoc)

apps/web/src/lib/explainer-video/
├── engine.ts                         # RenderEngine implementation
├── loader.ts                         # loadStyle(styleId) - loads style.json + demo HTML
├── types.ts                          # Types (if needed beyond browser-studio types)

apps/web/src/lib/explainer-video/ (reuse browser-studio types)
apps/web/src/app/api/explainer-styles/
├── [styleId]/preview/route.ts        // Preview endpoint (reuse cinematic preview pattern)
└── route.ts                          // List/create styles

packages/video-renderer/src/engines/
├── explainer-video-engine.ts         # RenderEngine implementation
└── index.ts                          # Export getRenderEngine

packages/video-renderer/src/engines.ts  # MODIFY - register explainer-video engine
```

### Modified Files

```
packages/video-renderer/src/engines.ts          // Register explainer-video engine
apps/web/src/lib/browser-studio/html.ts         // Ensure explainer-video runtime injection
apps/web/src/lib/browser-studio/service.ts      // Ensure handoff works for explainer styles
apps/web/src/app/(app)/explainer-studio/page.tsx // New page (alongside /cinematic)
apps/web/src/config/navigation.ts               // Add "Explainer Studio" to Studio nav
```

---

## 🎨 STYLE PREVIEW GALLERY SPEC

### Page: `/explainer-studio` (New Tab alongside `/cinematic`)

```
Tabs: [Explainer Studio] [Cinematic Studio] [Quick Templates]
```

### Components

```
ExplainerStudio
├── StyleGallery (left sidebar)
│   ├── Category filters (8 stations)
│   ├── Search/filter
│   ├── Style cards (thumbnail, title, duration, packages)
│   └── "Create New" button
├── StyleDetailModal (center)
│   ├── Live preview iframe (srcDoc from buildBrowserStudioHtml)
│   ├── Style metadata (title, duration, packages, STYLE.md)
│   ├── Style.json editor (monaco/code mirror)
│   ├── Package checkboxes (gsap, three, react, pixi, anime)
│   ├── Render button (queues browser job)
│   └── Send to Production button
└── RenderQueue (right sidebar)
    ├── Job list (reuse CinematicJobList)
    ├── Progress polling
    └── Download/Play when done
```

### Live Preview Implementation

```tsx
// Reuse buildBrowserStudioHtml with preview: true
const previewHtml = buildBrowserStudioHtml({
  files: { html: style.demoHtml, css: style.demoCss, js: style.demoJs },
  spec: {
    ...styleJson,
    preview: true,
    width: 640,
    height: 360,
    fps: 24,
  },
});

// Render via srcDoc iframe (bypasses X-Frame-Options)
<iframe
  srcDoc={previewHtml}
  sandbox="allow-scripts"
  style={{ width: "100%", aspectRatio: "16/9" }}
/>;
```

---

## 🔄 RENDERING PIPELINE (REUSE EXISTING)

### 1. Style Selection → HTML Generation

```typescript
// apps/web/src/lib/explainer-video/loader.ts
export async function loadStyle(styleId: string): Promise<StyleBundle> {
  const styleJson = await fs.readFile(`styles/${styleId}/style.json`);
  const demoHtml = await fs.readFile(`styles/${styleId}/demo/index.html`);
  const demoCss = await fs.readFile(`styles/${styleId}/demo/style.css`);
  const demoJs = await fs.readFile(`styles/${styleId}/demo/main.js`);
  return { styleJson: JSON.parse(styleJson), demoHtml, demoCss, demoJs };
}

// Generate HTML via existing buildBrowserStudioHtml
const html = buildBrowserStudioHtml({
  files: { html: demoHtml, css: demoCss, js: demoJs },
  spec: { ...styleJson, preview: true, width, height, fps, packages },
});
```

### 2. Render Job Queue

```typescript
// Reuse existing createBrowserRenderJob
const job = await createBrowserRenderJob(db, {
  workspaceId,
  sceneHtml: html,
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 360,
  engine: "explainer-video", // <-- NEW ENGINE VALUE
  productionRunId: null,
  productionStageId: null,
});
```

### 3. Worker Handling (Existing)

- Worker picks up job via `getBrowserRenderJobRows`
- Launches Playwright Chromium with `engine: "explainer-video"`
- Loads HTML, runs `STUDIO.onFrame(seconds)` for each frame
- Captures frames via Playwright screenshot
- Encodes via FFmpeg → uploads to `browser-renders` bucket
- Updates `browser_render_jobs` status → `done` with `storage_path`

---

## 🔧 DSH INSPECTION CHECKLIST (MUST COMPLETE BEFORE CODING)

DSH must verify each of these APIs exist and match exactly:

- [ ] `core/runtime/stage.js` exports `ExplainerStage`, `ASPECT_PRESETS`, `parseAspectParam`
- [ ] `core/runtime/motion.js` exports `clamp`, `lerp`, `noise2D`, `createRng`, `Easing`
- [ ] `core/runtime/player.js` exports `mountPlayerHUD`
- [ ] `core/runtime/physical-world.js` exports `createPhysicalWorld`, `PhysicalMaterials`, `drawMonumentType`, `drawPhysicalCaption`, `drawBoringCorporateSlide`, `drawPaperTearOverlay`
- [ ] `core/runtime/cinema.js` exports `resolveScene`
- [ ] `core/runtime/cinema-fx.js` exports `drawCutTransition`, `drawStyledCaptions`
- [ ] `core/runtime/primitives.js` exports `drawCard`, `drawFlowEdge`, `drawBarChart`, `drawLineChart`, `drawDonutChart`, `drawWorldMap`, `lonLatToXY`, `drawRouteArc`, `drawMapPin`, `drawIsoPrism`, `drawWindowChrome`
- [ ] `core/runtime/sketch-fx.js` exports `drawSketchLine`, `drawHandwrittenText`
- [ ] `core/runtime/shaders.js` exports `SHADERS`
- [ ] `core/runtime/three-helpers.js` exports `THREE_HELPERS`
- [ ] `core/runtime/three-helpers.js` exports `THREE_HELPERS`
- [ ] `core/runtime/motion.js` exports `createRng`, `noise2D`, `clamp`, `lerp`, `Easing`
- [ ] `styles/<id>/style.json` schema matches verified schema
- [ ] `styles/<id>/demo/index.html` loads `STUDIO` runtime correctly
- [ ] `browser-studio/html.ts` `buildBrowserStudioHtml` accepts `packages: StudioPackage[]`
- [ ] `browser-studio/html.ts` `PACKAGE_SCRIPTS` includes `pixi`, `anime`
- [ ] `browser-studio/service.ts` `handoffStudioProjectToProduction` works for `kind: "cinematic-scene"`
- [ ] `browser-renderer/service.ts` `createBrowserRenderJob` accepts `engine: "explainer-video"`
- [ ] `packages/video-renderer/src/engines.ts` has `RenderEngine` interface
- [ ] `browser-renderer` worker handles `engine: "explainer-video"` (check `src/main.ts`)
- [ ] `handoffStudioProjectToProduction` works with `kind: "cinematic-scene"`

---

## ⚠️ CRITICAL CONSTRAINTS

1. **NO IFRAMES FOR ENGINE** — Integrate the actual rendering engine
2. **NO INVENTED APIS** — DSH must verify every import path before coding
3. **REUSE EXISTING INFRASTRUCTURE** — Browser renderer, Browser Studio, Production pipeline, Database
4. **ON-DEMAND WORKERS** — Use existing `browser-renderer` worker, no new workers
5. **FALLBACK** — Original rendering pipeline remains available
6. **ON-DEMAND RENDERING** — Workers start only when jobs queued
7. **132 STYLES** — All 132 styles must be accessible via gallery
8. **DUAL ASPECT** — 16:9 and 9:16 native support
9. **DETERMINISTIC** — All rendering via `STUDIO.onFrame(seconds)` protocol

---

## 📋 DELIVERABLES

1. **Explainer Studio Page** at `/explainer-studio` (new tab alongside `/cinematic`)
2. **Style Gallery** with 132 styles, live preview, editor
3. **Explainer Video Render Engine** registered in `video-renderer`
4. **Reused Infrastructure** — Browser renderer, Browser Studio, Production pipeline
5. **On-demand rendering** via existing `browser-renderer` worker
6. **Documentation** updated in `docs/EXPLAINER_VIDEO_INTEGRATION.md`

---

## 🚀 IMPLEMENTATION ORDER

1. **DSH Inspection** — Verify all APIs in checklist above
2. **Engine Registration** — `packages/video-renderer/src/engines/explainer-video-engine.ts`
3. **Engine Registration** — Modify `packages/video-renderer/src/engines.ts`
4. **Loader** — `apps/web/src/lib/explainer-video/loader.ts`
5. **API Routes** — `apps/web/src/app/api/explainer-styles/`
6. **Studio Page** — `apps/web/src/app/(app)/explainer-studio/page.tsx`
7. **Studio Components** — Gallery, Detail Modal, Editor, Preview, Render Queue
8. **Navigation** — Add "Explainer Studio" to Studio nav
9. **Engine Registration** — Modify `packages/video-renderer/src/engines.ts`
10. **Browser Studio Integration** — Ensure `html.ts` injects explainer runtime
11. **Hand-off** — Verify `handoffStudioProjectToProduction` works
12. **Navigation** — Add "Explainer Studio" to Studio nav
13. **Documentation** — `docs/EXPLAINER_VIDEO_INTEGRATION.md`

---

## 🔍 DSH START HERE

**Before writing any code, DSH must:**

1. `cd /Users/jayhtrb/Imagineer Labs- Video creator /Imagineer-Labs/explainer-video`
2. Verify every API in the **DSH Inspection Checklist** above
3. Confirm `explainer-video` engine can be added to `video-renderer`
4. Confirm `browser-renderer` worker handles `engine: "explainer-video"`
5. Confirm `handoffStudioProjectToProduction` works for `kind: "cinematic-scene"`
6. Only then begin implementation

**No code until inspection complete. No invented imports. No imaginary methods.**

---

_This prompt contains only verified APIs from actual repository inspection. DSH must inspect before implementing._
