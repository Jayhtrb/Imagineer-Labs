import "server-only";

import {
  catalogueEntrySchema,
  isTestProviderReference,
  type CapabilityAvailability,
  type CatalogueEntry,
  type CatalogueEntryType,
  type CataloguePricing,
} from "@imagineer/production";
import { findPrice } from "@imagineer/providers";
import { listConnectors } from "@/lib/connectors/service";
import { listModelOptions } from "@/lib/director/service";
import { listSkills } from "@/lib/skills/service";
import { listVoiceConnections } from "@/lib/voice/service";
import { listImageModels } from "@/lib/visual-assets/service";
import type { DB } from "@/lib/video/service";
import { buildProductionRegistry } from "./capabilities";

/**
 * Live unified capability catalogue: P0 registry tools/engines + the Skill
 * Library + API Hub models + MCP connectors (integrations) + reusable
 * workflows. Every entry's availability is observed live (or from persisted
 * human evaluations for external entries) — nothing is hard-coded as
 * available.
 */

export interface CapabilityCatalogue {
  entries: CatalogueEntry[];
  byId: Map<string, CatalogueEntry>;
  counts: Record<CatalogueEntryType, number>;
  loadedAt: string;
}

const IN_REPO_LICENSE = {
  license: "Imagineer Labs (in-repo)",
  notes: "Shipped with the platform; no external license.",
  requiresReview: false,
};
const IN_REPO_HOSTING = {
  requirement: "in-repo" as const,
  notes: "Runs in the Next.js server-action runtime.",
};
const IN_REPO_PRICING: CataloguePricing = {
  status: "free",
  unit: null,
  inputPerMillionUsd: null,
  outputPerMillionUsd: null,
  notes: "In-repo engine; no provider charge.",
};
const PROVIDER_LICENSE = {
  license: "Provider terms via your API Hub connection",
  notes: "Usage is billed by the provider and recorded in the API Hub ledger.",
  requiresReview: false,
};
const BROWSER_ENGINE_PRICING: CataloguePricing = {
  status: "free",
  unit: null,
  inputPerMillionUsd: null,
  outputPerMillionUsd: null,
  notes: "Self-hosted browser compute; infrastructure cost is not metered in the API Hub.",
};
const PROVIDER_PRICING_UNKNOWN: CataloguePricing = {
  status: "unknown",
  unit: null,
  inputPerMillionUsd: null,
  outputPerMillionUsd: null,
  notes: "Cost depends on the selected model and provider pricing.",
};

interface ToolMeta {
  type: "engine" | "tool";
  purpose: string;
  description: string;
  inputs?: Array<{ name: string; type: string; required?: boolean; description?: string }>;
  outputs?: Array<{ name: string; type: string; description?: string }>;
  dependencies?: string[];
  compatibility?: string[];
  hosting: {
    requirement:
      | "in-repo"
      | "provider-api"
      | "render-worker"
      | "browser-worker"
      | "external-mcp"
      | "prompt-only"
      | "workspace";
    notes?: string;
  };
  licensing: { license: string; notes?: string; requiresReview?: boolean };
  pricing: CataloguePricing;
  alternatives?: string[];
}

const TOOL_META: Record<string, ToolMeta> = {
  "brief.compile": {
    type: "engine",
    purpose: "Compile the user brief and channel rules into one validated brief document.",
    description: "Deterministic local engine. No provider calls.",
    inputs: [{ name: "run.brief", type: "json", required: true }],
    outputs: [{ name: "briefDocument", type: "json" }],
    hosting: IN_REPO_HOSTING,
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
  },
  "script.compile": {
    type: "engine",
    purpose: "Compile the storyboard narration into a formatted script with timing estimates.",
    description: "Deterministic local engine.",
    inputs: [{ name: "storyboard", type: "json", required: true }],
    outputs: [
      { name: "script", type: "text" },
      { name: "wordCount", type: "number" },
    ],
    dependencies: ["storyboard.compile"],
    hosting: IN_REPO_HOSTING,
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
  },
  "storyboard.compile": {
    type: "engine",
    purpose:
      "Validate and normalize scenes, shots, timing, transitions and diagram steps into the shared shot schema.",
    description: "Deterministic local engine.",
    inputs: [{ name: "storyboard", type: "json", required: true }],
    outputs: [{ name: "storyboard", type: "json" }],
    hosting: IN_REPO_HOSTING,
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
  },
  "composition.assemble": {
    type: "engine",
    purpose:
      "Build a validated Video Core composition from the storyboard (headline layers, transitions, 2D motion presets and native diagram layouts).",
    description:
      "Uses the existing Video Core schema. Supports a motion profile (minimal/kinetic/cinematic) and diagram layouts built from shot diagram steps; images and narration attach to the composition in later stages.",
    inputs: [
      { name: "storyboard", type: "json", required: true },
      {
        name: "motionProfile",
        type: "enum(minimal|kinetic|cinematic)",
        description: "Applied to entrances/transitions by the motion.2d presets.",
      },
      {
        name: "layout",
        type: "enum(hero|diagram)",
        description: "Diagram scenes render shot.diagram as boxes/labels with native shapes.",
      },
    ],
    outputs: [{ name: "compositionId", type: "uuid" }],
    compatibility: ["Video Core native 2D composition model"],
    hosting: IN_REPO_HOSTING,
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
  },
  "motion.2d": {
    type: "engine",
    purpose:
      "2D motion presets (animated entrances, transitions, kinetic text) applied by the editing stage.",
    description:
      "Applied by composition.assemble via the editing stage input motionProfile. Kinetic uses more animated entrances and typewriter headlines; minimal/cinematic stay calm.",
    inputs: [{ name: "profile", type: "enum(minimal|kinetic|cinematic)", required: true }],
    outputs: [{ name: "animatedComposition", type: "render" }],
    dependencies: ["composition.assemble"],
    compatibility: ["Video Core presets"],
    hosting: IN_REPO_HOSTING,
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
    alternatives: ["composition.assemble"],
  },
  "diagram.builder": {
    type: "engine",
    purpose:
      "Native diagram layouts (numbered step boxes, connectors and labels) built with Video Core shapes during editing.",
    description:
      "Applied by composition.assemble when the editing input layout=diagram and a shot carries diagram steps. Deterministic native shapes; no text-in-image generation.",
    inputs: [
      {
        name: "steps",
        type: "json",
        required: true,
        description: "2–6 labelled diagram steps per scene.",
      },
    ],
    outputs: [{ name: "diagramLayers", type: "render" }],
    dependencies: ["composition.assemble"],
    compatibility: ["Video Core shape/text layers"],
    hosting: IN_REPO_HOSTING,
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
    alternatives: ["image.generate"],
  },
  "diagram.generate": {
    type: "tool",
    purpose:
      "AI-generated diagrams and flowcharts (not available — no diagram-generation engine is connected).",
    description:
      "Registered so the Director can report the gap and prefer the native diagram.builder alternative.",
    dependencies: [],
    compatibility: ["Requires a diagram-generation engine (none connected)"],
    hosting: { requirement: "provider-api", notes: "No provider is wired for diagram generation." },
    licensing: { license: "Unknown", notes: "No engine connected.", requiresReview: true },
    pricing: {
      status: "unknown",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Unavailable.",
    },
    alternatives: ["diagram.builder"],
  },
  "text.generate": {
    type: "tool",
    purpose:
      "Chat completion for planning, scripts and copy through the healthy LLM connections in the API Hub.",
    description:
      "Provider-backed tool via API Hub; the planning model is bound from the catalogue.",
    inputs: [
      { name: "prompt", type: "text", required: true },
      { name: "system", type: "text" },
    ],
    outputs: [{ name: "text", type: "text" }],
    compatibility: ["Requires a healthy chat model in the API Hub"],
    hosting: {
      requirement: "provider-api",
      notes: "Called through API Hub encrypted connections.",
    },
    licensing: PROVIDER_LICENSE,
    pricing: {
      ...PROVIDER_PRICING_UNKNOWN,
      unit: "tokens",
      notes: "Cost depends on the bound planning model.",
    },
  },
  "image.generate": {
    type: "tool",
    purpose:
      "Generate and approve scene images through the existing Visual Asset Studio, then place them in the composition.",
    description:
      "Provider-backed tool via Visual Asset Studio (propose → generate → approve → insert).",
    inputs: [
      { name: "prompt", type: "text", required: true },
      { name: "aspectRatio", type: "text", required: true },
    ],
    outputs: [{ name: "images", type: "image[]" }],
    dependencies: ["composition.assemble"],
    compatibility: ["Requires a live OpenAI or Gemini image model in the API Hub"],
    hosting: {
      requirement: "provider-api",
      notes: "Visual Asset Studio calls the provider with API Hub keys.",
    },
    licensing: PROVIDER_LICENSE,
    pricing: {
      status: "unpriced",
      unit: "images",
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Per-image pricing is not modelled; API Hub stores image usage unpriced.",
    },
    alternatives: ["diagram.builder"],
  },
  "audio.narration": {
    type: "tool",
    purpose:
      "Generate voiceover/dialogue with the existing Voice Engine and place takes (with subtitles) on the composition.",
    description:
      "Provider-backed tool via the Voice Engine (create segment → generate → place on timeline).",
    inputs: [
      { name: "script", type: "text", required: true },
      {
        name: "voice/role",
        type: "text",
        description: "Voice connection, voice and role (voiceover or dialogue).",
      },
    ],
    outputs: [{ name: "audio", type: "audio[]" }],
    dependencies: ["composition.assemble"],
    compatibility: ["Requires a healthy voice connection (e.g. ElevenLabs) in the API Hub"],
    hosting: {
      requirement: "provider-api",
      notes: "Voice Engine calls the voice provider with API Hub keys.",
    },
    licensing: PROVIDER_LICENSE,
    pricing: {
      ...PROVIDER_PRICING_UNKNOWN,
      unit: "characters",
      notes: "Cost depends on the bound voice model and configured character pricing.",
    },
  },
  "video.render": {
    type: "engine",
    purpose:
      "Render the composition to MP4 through the existing render queue and worker (resvg → ffmpeg).",
    description: "Long-running asynchronous native render. Requires a running render worker.",
    inputs: [{ name: "compositionId", type: "uuid", required: true }],
    outputs: [
      { name: "renderJobId", type: "uuid" },
      { name: "mp4", type: "video/mp4" },
    ],
    dependencies: ["composition.assemble"],
    compatibility: [
      "Requires a running services/render-worker",
      "MP4 output in the renders bucket",
    ],
    hosting: {
      requirement: "render-worker",
      notes: "Claimed by services/render-worker; async queue.",
    },
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
  },
  "qa.verify": {
    type: "engine",
    purpose:
      "Deterministic delivery checks: storyboard, composition validity, rendered output, image/narration coverage and duration.",
    description: "Deterministic local QA; no LLM judgement is fabricated.",
    inputs: [{ name: "stage outputs", type: "json", required: true }],
    outputs: [
      { name: "passed", type: "boolean" },
      { name: "checks", type: "json[]" },
    ],
    dependencies: ["video.render"],
    hosting: IN_REPO_HOSTING,
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
  },
  "delivery.package": {
    type: "engine",
    purpose:
      "Register the final video in the asset registry and assemble the review package (MP4, storyboard, script, images, narration) in AWAITING REVIEW.",
    description: "Deterministic local packaging. Never publishes automatically.",
    inputs: [{ name: "render output", type: "json", required: true }],
    outputs: [{ name: "deliverables", type: "json[]" }],
    dependencies: ["video.render", "qa.verify"],
    hosting: IN_REPO_HOSTING,
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
  },
  "asset.discover": {
    type: "engine",
    purpose:
      "Find ready assets in the workspace library (images, recurring brand assets) for reuse.",
    description: "Deterministic local asset library query.",
    inputs: [{ name: "query", type: "text" }],
    outputs: [{ name: "assets", type: "json[]" }],
    hosting: IN_REPO_HOSTING,
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
  },
  "research.web": {
    type: "tool",
    purpose:
      "Web research with sources before scripting (not available — no web research provider is connected).",
    description: "Registered as unavailable so the Director reports the gap honestly.",
    compatibility: ["Requires a web research/search provider (none connected)"],
    hosting: { requirement: "provider-api", notes: "No research provider is wired." },
    licensing: { license: "Unknown", notes: "No provider connected.", requiresReview: true },
    pricing: {
      status: "unknown",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Unavailable.",
    },
    alternatives: [],
  },
  "video.generate": {
    type: "tool",
    purpose:
      "AI video generation for motion footage or full scenes (not available — no video-generation provider is connected).",
    description:
      "The native renderer can animate stills and diagrams; there is no AI video-generation provider.",
    compatibility: ["Requires an AI video-generation provider (none connected)"],
    hosting: { requirement: "provider-api", notes: "No video provider is wired." },
    licensing: { license: "Unknown", notes: "No provider connected.", requiresReview: true },
    pricing: {
      status: "unknown",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Unavailable.",
    },
    alternatives: ["image.generate", "motion.2d"],
  },
  "animation.generate": {
    type: "tool",
    purpose:
      "Generate bespoke character or motion animation (not available — no animation-generation engine is registered).",
    description: "Motion comes from Video Core presets and the motion.2d capability.",
    compatibility: ["Requires an animation-generation engine (none connected)"],
    hosting: { requirement: "provider-api", notes: "No animation engine is wired." },
    licensing: { license: "Unknown", notes: "No engine connected.", requiresReview: true },
    pricing: {
      status: "unknown",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Unavailable.",
    },
    alternatives: ["motion.2d"],
  },
  "character.animate": {
    type: "tool",
    purpose:
      "Generic character-animation request (placeholder). Use rigby2d.animate for real 2D skeletal character rigging/animation; consistent character stills can be generated with image.generate.",
    description:
      "This generic placeholder stays unavailable; the concrete 2D character-animation engine is rigby2d.animate (Rigby2D), which rigs, animates and exports original characters.",
    compatibility: ["Use rigby2d.animate instead"],
    hosting: {
      requirement: "provider-api",
      notes: "No generic character engine; see rigby2d.animate.",
    },
    licensing: {
      license: "Unknown",
      notes: "Placeholder; see rigby2d.animate.",
      requiresReview: true,
    },
    pricing: {
      status: "unknown",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Unavailable.",
    },
    alternatives: ["rigby2d.animate", "image.generate", "audio.narration"],
  },
  "render.browser": {
    type: "tool",
    purpose:
      "Generic browser HTML/canvas renderer. The isolated browser worker now backs the Wave 1 scene engines (huashu.motion, papercraft.scene, lineart.animation, hyperframes.render); no separate generic render.browser stage capability is registered.",
    description:
      "Use a Wave 1 scene engine capability; the browser-renderer worker is wired into production through the scene_production stages.",
    compatibility: ["Requires the browser-renderer worker and Chromium (not deployed)"],
    hosting: {
      requirement: "browser-worker",
      notes: "services/browser-renderer is not deployed or wired into the orchestrator.",
    },
    licensing: IN_REPO_LICENSE,
    pricing: IN_REPO_PRICING,
    alternatives: ["composition.assemble", "motion.2d"],
  },
  "visual.analyze": {
    type: "tool",
    purpose:
      "Analyse frames or footage for visual understanding (not available inline — Video Analyzer is a separate tool).",
    description:
      "Video Analyzer exists as a separate page; it is not wired into the production runtime.",
    compatibility: ["Requires inline visual analysis (not wired)"],
    hosting: { requirement: "provider-api", notes: "Separate Video Analyzer tool only." },
    licensing: { license: "Unknown", notes: "Not wired.", requiresReview: true },
    pricing: {
      status: "unknown",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Unavailable.",
    },
    alternatives: [],
  },
  "huashu.motion": {
    type: "tool",
    purpose:
      "Render Huashu Art Motion explainer clips (clip grammars, themes and Canvas 2D animation workflow) through the isolated browser renderer.",
    description:
      "Selected Huashu grammars (t3_finance_chart, y5_kinetic_type, y3_whiteboard, t1_3b1b) run from a vendored, self-contained runtime; a deterministic HTML clip is queued to browser-renderer for each assigned scene and validated before use in a mixed render.",
    inputs: [
      { name: "scene_indexes", type: "number[]", required: true },
      {
        name: "grammar",
        type: "text",
        description: "Optional override; auto-selected from the scene when omitted.",
      },
      { name: "theme", type: "text", description: "Optional Huashu palette name." },
    ],
    outputs: [
      {
        name: "scene_clips",
        type: "video[]",
        description: "Validated H.264 scene clips in browser-renders storage.",
      },
    ],
    dependencies: ["composition.assemble", "video.render"],
    compatibility: [
      "services/browser-renderer with headless Chromium + FFmpeg",
      "Requires BROWSER_RENDER_ENABLED=true",
    ],
    hosting: {
      requirement: "browser-worker",
      notes:
        "Runs in the isolated browser-renderer worker; vendored MIT runtime (no remote code or network).",
    },
    licensing: {
      license: "MIT (Huashu Art Motion © 2026 alchaincyf); vendored fonts OFL 1.1",
      notes:
        "Selected runtime, grammars and fonts vendored under vendor/wave1/huashu; see third-party notices.",
      requiresReview: false,
    },
    pricing: BROWSER_ENGINE_PRICING,
    alternatives: ["motion.2d", "diagram.builder", "lineart.animation"],
  },
  "papercraft.scene": {
    type: "tool",
    purpose:
      "Generate and render a pop-up papercraft diorama scene with the Papercraft 2D kit and fixed pop-up harness.",
    description:
      "A reusable papercraft scene generator emits a self-contained HTML scene using the vendored Papercraft 2D kit; browser-renderer steps the harness deterministically and validates each clip before mixed rendering.",
    inputs: [{ name: "scene_indexes", type: "number[]", required: true }],
    outputs: [
      {
        name: "scene_clips",
        type: "video[]",
        description: "Validated H.264 scene clips in browser-renders storage.",
      },
    ],
    dependencies: ["composition.assemble", "video.render"],
    compatibility: [
      "services/browser-renderer with headless Chromium + FFmpeg",
      "Requires BROWSER_RENDER_ENABLED=true",
    ],
    hosting: {
      requirement: "browser-worker",
      notes: "Canvas 2D harness; no WebGL needed. Runs in the isolated browser-renderer worker.",
    },
    licensing: {
      license: "MIT (Papercraft © 2026 Shikhar)",
      notes:
        "Selected 2D kit and harness vendored under vendor/wave1/papercraft; see third-party notices.",
      requiresReview: false,
    },
    pricing: BROWSER_ENGINE_PRICING,
    alternatives: ["huashu.motion", "image.generate", "motion.2d"],
  },
  "lineart.animation": {
    type: "tool",
    purpose:
      "Render an animated ink-on-paper line-art scene from SVG primitives, a gait solver, motion helpers and day/night palette.",
    description:
      "The Line Art Animation kit's TypeScript library is vendored into a deterministic SVG scene driven frame-by-frame by browser-renderer; validated clips are used by the mixed render.",
    inputs: [{ name: "scene_indexes", type: "number[]", required: true }],
    outputs: [
      {
        name: "scene_clips",
        type: "video[]",
        description: "Validated H.264 scene clips in browser-renders storage.",
      },
    ],
    dependencies: ["composition.assemble", "video.render"],
    compatibility: [
      "services/browser-renderer with headless Chromium + FFmpeg",
      "Requires BROWSER_RENDER_ENABLED=true",
    ],
    hosting: {
      requirement: "browser-worker",
      notes: "Runs in the isolated browser-renderer worker; no external assets or network.",
    },
    licensing: {
      license: "MIT (Line Art Animation © 2026 JDhruv14)",
      notes:
        "The four dependency-free lib modules and an original scene adapter are under vendor/wave1/lineart and scripts/wave1.",
      requiresReview: false,
    },
    pricing: BROWSER_ENGINE_PRICING,
    alternatives: ["huashu.motion", "motion.2d", "image.generate"],
  },
  "hyperframes.render": {
    type: "tool",
    purpose:
      "Render an HTML/CSS/GSAP composition to MP4 with the official HyperFrames CLI in isolated browser compute.",
    description:
      "Generates a HyperFrames composition (data-composition-id, timed .clip elements, paused GSAP timeline registered on window.__timelines) and renders it via the official HyperFrames CLI subprocess in the browser-renderer worker; requires the pinned CLI and headless Chromium.",
    inputs: [{ name: "scene_indexes", type: "number[]", required: true }],
    outputs: [
      {
        name: "scene_clips",
        type: "video[]",
        description: "Validated H.264 scene clips in browser-renders storage.",
      },
    ],
    dependencies: ["composition.assemble", "video.render"],
    compatibility: [
      "services/browser-renderer with headless Chromium + FFmpeg",
      "hyperframes CLI pinned",
      "Requires BROWSER_RENDER_ENABLED=true",
    ],
    hosting: {
      requirement: "browser-worker",
      notes:
        "Official hyperframes CLI runs as an isolated subprocess with a sanitized environment; no service-role credentials reach it.",
    },
    licensing: {
      license: "Apache-2.0 (HyperFrames © HeyGen); GSAP 3.15 under its standard license",
      notes:
        "hyperframes npm CLI pinned; GSAP dist vendored under vendor/wave1/gsap; self-contained compositions only.",
      requiresReview: false,
    },
    pricing: BROWSER_ENGINE_PRICING,
    alternatives: ["huashu.motion", "render.browser"],
  },
  "explainer.video": {
    type: "tool",
    purpose:
      "Render explainer scenes from the Explainer Video style library (132 deterministic Three.js/Canvas/WebGL templates across 8 editorial categories).",
    description:
      "Selects a vendored Explainer Video style (or lets the planner choose one per scene), queues a capture document to the existing browser-renderer worker, and the worker serves the style demo + runtime over loopback HTTP and drives its deterministic window.seekTo(seconds) protocol to produce a validated H.264 scene clip. Supports 16:9 and 9:16; no new queue, worker or storage bucket.",
    inputs: [
      { name: "scene_indexes", type: "number[]", required: true },
      {
        name: "style_id",
        type: "text",
        description:
          "Optional Explainer Video style id (e.g. vox-halftone, kurzgesagt-cosmos). When omitted a style is chosen deterministically for the scene.",
      },
      {
        name: "scene_styles",
        type: "json",
        description: "Optional map of scene index to style id for per-scene art direction.",
      },
    ],
    outputs: [
      {
        name: "scene_clips",
        type: "video[]",
        description: "Validated H.264 scene clips in browser-renders storage.",
      },
    ],
    dependencies: ["composition.assemble", "video.render"],
    compatibility: [
      "services/browser-renderer with headless Chromium + FFmpeg (WebGL via SwiftShader supported)",
      "Requires BROWSER_RENDER_ENABLED=true",
      "Vendored Explainer Video runtime at apps/web/vendor/batch2/explainer-video (EXPLAINER_VIDEO_ROOT override)",
    ],
    hosting: {
      requirement: "browser-worker",
      notes:
        "Runs inside the existing browser-renderer worker. The worker serves the vendored runtime and style demo from a loopback HTTP server for the duration of one job; no CDN, GitHub Pages or external network access.",
    },
    licensing: {
      license: "MIT — Explainer Video © 2026 Crazy Mei; three.js 0.170 MIT",
      notes:
        "Runtime, 132 style templates and the minimal three.js subset are vendored under apps/web/vendor/batch2/explainer-video; see vendor/batch2/NOTICE.md.",
      requiresReview: false,
    },
    pricing: BROWSER_ENGINE_PRICING,
    alternatives: ["huashu.motion", "hyperframes.render", "browser.studio"],
  },
  "browser.studio": {
    type: "tool",
    purpose:
      "AI Browser Studio: generate, inspect, repair and render self-contained HTML/CSS/JS/SVG/Canvas/React/GSAP/Three.js browser animations through the isolated browser renderer.",
    description:
      "Autopilot writes a versioned browser project from a scene brief (or renders a saved Studio version handed off from Interactive Studio), inspects a deterministic screenshot + runtime diagnostics in the isolated browser worker, repairs defects and renders a validated H.264 scene clip. Videos are mixed with images, narration and subtitles by the existing render worker. Requires the browser-renderer worker, BROWSER_RENDER_ENABLED=true and a healthy chat model for AI generation.",
    inputs: [
      {
        name: "scene_indexes",
        type: "number[]",
        description: "Optional explicit scene index assignment; omitted means resolver allocation.",
      },
      {
        name: "studio_project_id",
        type: "text",
        description: "Optional saved Browser Studio project handed off from Interactive Studio.",
      },
      {
        name: "studio_version_id",
        type: "text",
        description: "Optional exact immutable version to render for the hand-off.",
      },
    ],
    outputs: [
      {
        name: "scene_clips",
        type: "video[]",
        description:
          "Validated H.264 scene clips in browser-renders storage plus Studio project/version provenance.",
      },
    ],
    dependencies: ["composition.assemble", "video.render"],
    compatibility: [
      "services/browser-renderer with headless Chromium + FFmpeg",
      "Requires BROWSER_RENDER_ENABLED=true",
      "AI autopilot generation requires a healthy chat model in API Hub",
    ],
    hosting: {
      requirement: "browser-worker",
      notes:
        "Runs in the isolated browser-renderer worker; AI code generation only writes validated project files (no shell/filesystem/network tools).",
    },
    licensing: {
      license:
        "In-repo — original Imagineer Labs adapters; GSAP 3.15, Three.js and React under their respective licenses",
      notes:
        "Vendored/runtime packages are allowlisted; external URLs and network access are blocked by the Studio builder and browser worker.",
      requiresReview: false,
    },
    pricing: BROWSER_ENGINE_PRICING,
    alternatives: ["hyperframes.render", "huashu.motion", "lineart.animation"],
  },
  "audio.music": {
    type: "tool",
    purpose:
      "Generate background music for the production (not available — no music-generation provider is connected).",
    description:
      "Only narration audio is available today; Video Core can synthesize procedural tones, not music.",
    compatibility: ["Requires a music-generation provider (none connected)"],
    hosting: { requirement: "provider-api", notes: "No music provider is wired." },
    licensing: { license: "Unknown", notes: "No provider connected.", requiresReview: true },
    pricing: {
      status: "unknown",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Unavailable.",
    },
    alternatives: [],
  },
  "hermes.execute": {
    type: "engine",
    purpose:
      "Optional autonomous agent backend (Hermes Agent, MIT) for multi-step coding, research, creative-production and automation tasks.",
    description:
      "Runs the MIT-licensed Hermes Agent (NousResearch/hermes-agent) as an isolated production-worker subprocess in a fresh workspace and HERMES_HOME. It can use its own tools, skills, memory, subagents and MCP servers, and routes model calls through an existing API Hub LLM credential (no duplicated provider keys). Results, tool calls, token usage and generated files are persisted as production assets; it is an optional enrichment stage whose failure does not block the core video pipeline. Install with scripts/setup-batch1.sh; requires CREDENTIALS_ENCRYPTION_KEYS and a healthy API Hub LLM connection on the worker host.",
    inputs: [
      {
        name: "task",
        type: "text",
        description: "Optional explicit task; defaults to a production-context prompt.",
      },
      { name: "mode", type: "enum(research|coding|creative|automation)" },
      {
        name: "connectionId",
        type: "uuid",
        description: "Optional API Hub LLM connection override.",
      },
      { name: "model", type: "text" },
    ],
    outputs: [
      { name: "text", type: "text", description: "Final Hermes response." },
      { name: "toolCalls", type: "json", description: "Bounded tool_use/tool_result trace." },
      {
        name: "usage",
        type: "json",
        description: "Token counts, also recorded in the API Hub ledger as agent.hermes.",
      },
      {
        name: "artifacts",
        type: "files",
        description: "Generated files persisted to the connectors bucket + production_assets.",
      },
    ],
    compatibility: [
      "Production-worker host with the Hermes environment from scripts/setup-batch1.sh",
      "CREDENTIALS_ENCRYPTION_KEYS plus SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY on the worker",
      "A healthy API Hub LLM connection in the workspace",
    ],
    hosting: {
      requirement: "render-worker",
      notes:
        "Trusted worker subprocess only. Child env is an allowlist (PATH, isolated HOME/HERMES_HOME, TMPDIR plus the selected provider key); credentials are never written to config, logs or the workspace.",
    },
    licensing: {
      license: "MIT — Hermes Agent © 2025 Nous Research",
      notes:
        "Installed from the pinned upstream commit by scripts/setup-batch1.sh; not vendored in this repository. Model usage is billed by the selected API Hub provider.",
      requiresReview: false,
    },
    pricing: PROVIDER_PRICING_UNKNOWN,
    alternatives: ["workflow.native-production"],
  },
  "cli-anything.execute": {
    type: "tool",
    purpose:
      "Run approved CLI-Anything creative-application commands (Blender: scene, objects, materials, modifiers, cameras, lights, animation, headless preview/render) as structured CLI automation.",
    description:
      "Wraps installed CLI-Anything harnesses in an isolated workspace with allowlisted commands, no shell, argument path validation, wall-clock timeouts and artifact persistence. With the Blender harness it creates a scene JSON and a headless preview bundle (PNG) linked to production assets; the same tools are discoverable by agents/MCP clients through the Batch 1 bridge. Prefer Baku for deep Blender scene production and browser scene engines for browser-native motion; this bridge covers structured application operations.",
    inputs: [
      {
        name: "commands",
        type: "json",
        description:
          "Optional explicit array of CLI argument arrays; defaults to a small Blender scene + preview.",
      },
      { name: "width", type: "number", description: "Preview width (default 640)." },
      { name: "height", type: "number", description: "Preview height (default 360)." },
    ],
    outputs: [
      { name: "steps", type: "json", description: "Per-command exit codes and durations." },
      {
        name: "artifacts",
        type: "files",
        description:
          "Scene JSON and preview PNG persisted to the connectors bucket + production_assets.",
      },
    ],
    dependencies: ["composition.assemble"],
    compatibility: [
      "CLI-Anything blender harness installed in .venv-agent (scripts/setup-batch1.sh)",
      "Blender >= 4.2 on the worker host (4.5.17 LTS present here)",
      "Batch 1 bridge registered as an MCP connector for agent use",
    ],
    hosting: {
      requirement: "render-worker",
      notes:
        "Trusted worker subprocess; harness invoked without a shell in a fresh HOME/workspace with a sanitized environment. Only the Blender harness is installed on this host.",
    },
    licensing: {
      license:
        "Apache-2.0 — CLI-Anything (HKUDS); harness setup.py declares MIT; Blender is a separate GPL application",
      notes:
        "Upstream metadata conflict on the harness licence flagged for review. No CLI-Anything or Blender code is vendored in the app; the harness is installed from the pinned commit and invoked as a separate process.",
      requiresReview: true,
    },
    pricing: {
      status: "free",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Local CPU compute; no provider charge. Blender is free/open source.",
    },
    alternatives: ["baku.render", "browser.studio"],
  },
  "baku.render": {
    type: "engine",
    purpose:
      "Blender-powered 3D production backend (Baku 0.7.5): reset/open scenes, Psychoscript scene edits, preview renders, frame sequences and .blend export.",
    description:
      "Runs the externally installed GPL-3.0-or-later Baku CLI (`ba`) as a separate process with an isolated runtime/session, producing Blender 5.3 preview PNGs and .blend project files persisted as production assets. Supports CPU previews and optional isolated GPU render workers. It is a specialised 3D backend — it does not replace Cinematic Studio, Three.js or the browser scene engines — and is only available where Baku ships a build (Linux x86_64, macOS Apple Silicon, Windows x64). This host is macOS Intel, so the live capability is UNAVAILABLE here.",
    inputs: [
      {
        name: "script",
        type: "text",
        description: "Optional Psychoscript code for scene edits before rendering.",
      },
      { name: "width", type: "number" },
      { name: "height", type: "number" },
      { name: "fps", type: "number" },
    ],
    outputs: [
      { name: "steps", type: "json", description: "Per-command Baku exit codes and durations." },
      {
        name: "artifacts",
        type: "files",
        description:
          "Preview PNG and .blend persisted to the connectors bucket + production_assets.",
      },
    ],
    compatibility: [
      "Linux x86_64, macOS Apple Silicon or Windows x64 worker (NOT macOS Intel)",
      "Baku v0.7.5 installed from the signed release (ba on PATH or IMAGINEER_BAKU_BIN)",
      "BAKU_RUNTIME_DIR isolated per job; CPU previews use device CPU",
      "For MCP access: register `ba mcp --session <name>` in Connectors on a supported worker",
    ],
    hosting: {
      requirement: "render-worker",
      notes:
        "External ba/ba mcp subprocess invoked by the trusted worker; never vendored, linked or redistributed with Imagineer. Per-job isolated runtime and workspace; GPU work uses Baku's own isolated render workers.",
    },
    licensing: {
      license: "GPL-3.0-or-later — Baku (anomalyco/baku); © Baku contributors",
      notes:
        "GPL applies to Baku itself (it links Blender 5.3 in-process). Imagineer invokes the user-installed binary across a process boundary and does not distribute Baku. Review obligations before distributing a worker image that bundles Baku.",
      requiresReview: true,
    },
    pricing: {
      status: "free",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes:
        "Local compute only; CPU previews are free. Optional GPU worker capacity is infrastructure cost and not metered in the API Hub.",
    },
    alternatives: ["browser.studio", "huashu.motion", "cinematic-scene"],
  },
  "rigby2d.animate": {
    type: "engine",
    purpose:
      "Rig and animate original 2D skeletal characters with Rigby2D, then export sprite sheets, skeleton/atlas data or Defold models.",
    description:
      "Runs the official Rigby2D CLI/MCP tools (inspect, validate, add_bone/set_bone_key, add_animation, autorig, retarget, lip_sync, batch_edit) in an isolated production-worker workspace. Accepts a .rigby project, a Spine-compatible skeleton JSON, or generates an original geometric mascot; validates the rig and exports sprite sheets / skeleton+atlas / Defold. Outputs are persisted to the connectors bucket and production_assets. A dedicated 2D character-animation engine — not a rebuild of the Rigby2D editor.",
    inputs: [
      {
        name: "project_base64",
        type: "text",
        description:
          "Optional .rigby work file (base64) to import; otherwise skeleton or generated character.",
      },
      {
        name: "skeleton",
        type: "json",
        description:
          "Optional Spine-compatible skeleton JSON (bones/slots/animations) converted to a .rigby work file by Rigby2D.",
      },
      {
        name: "operations",
        type: "json",
        description:
          "Optional allowlisted Rigby2D MCP-tool edits: [{tool, args}] (add_bone, set_bone_key, add_animation, retarget_animation, batch_edit, …).",
      },
      {
        name: "export_format",
        type: "enum(spritesheet|json|skel|defold)",
        description: "Export format (default spritesheet).",
      },
      {
        name: "animations",
        type: "text[]",
        description: "Animation names to export (default all).",
      },
      { name: "fps", type: "number", description: "Sprite-sheet frame rate (default 15)." },
      {
        name: "render_video",
        type: "boolean",
        description:
          "Also run `rigby render` (needs optional Playwright in the Rigby2D folder + FFmpeg).",
      },
    ],
    outputs: [
      {
        name: "validation",
        type: "json",
        description: "Rigby2D project validation result.",
      },
      {
        name: "artifacts",
        type: "files",
        description:
          "Sprite sheet(s)+JSON or skeleton/atlas/Defold files, .rigby work file, persisted to the connectors bucket + production_assets.",
      },
    ],
    compatibility: [
      "Production-worker host with Node >= 20 (Rigby2D CLI runs from vendored source, no npm install needed for editing/export)",
      "Rigby2D vendored at vendor/batch2/rigby2d (or IMAGINEER_RIGBY2D_ROOT)",
      "Optional `rigby render` video path needs Playwright in the Rigby2D folder + FFmpeg",
    ],
    hosting: {
      requirement: "render-worker",
      notes:
        "Trusted worker subprocess only, with an isolated HOME/TMPDIR workspace, allowlisted commands/tools and workspace-confined paths. No Rigby2D GUI/Tauri app is launched.",
    },
    licensing: {
      license: "MIT OR Apache-2.0 — Rigby2D © 2026 jaisurya-dev-art",
      notes:
        "CLI/core/MCP source vendored under vendor/batch2/rigby2d. Upstream demo content (NILA/Rigbytron etc.) is under a separate demo licence and is NOT vendored or used; generated characters are original.",
      requiresReview: false,
    },
    pricing: BROWSER_ENGINE_PRICING,
    alternatives: ["browser.studio", "huashu.motion", "lineart.animation"],
  },
};

const WORKFLOW_ENTRIES = [
  {
    id: "workflow.native-production",
    type: "workflow",
    kind: "workflow",
    name: "Native production pipeline",
    purpose:
      "End-to-end native 2D production: AI Director planning, scene images, voice narration, Video Core composition (including 2D motion and native diagram layouts), async render, deterministic QA and delivery in AWAITING REVIEW.",
    description: "Executed by the P0 production orchestrator through the existing stage graph.",
    inputs: [{ name: "approved brief + channel profile", type: "json", required: true }],
    outputs: [{ name: "review package", type: "files" }],
    dependencies: [
      "text.generate",
      "composition.assemble",
      "video.render",
      "qa.verify",
      "delivery.package",
    ],
    compatibility: ["P0 production orchestrator", "API Hub", "render worker"],
    availability: {
      available: true,
      reason: "",
      providers: ["local", "render-worker"],
      source: "runtime",
    },
    licensing: { license: "Imagineer Labs (in-repo)", notes: "", requiresReview: false },
    hosting: { requirement: "in-repo", notes: "Runs as a persisted P0 production workflow." },
    pricing: {
      status: "free",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Workflow orchestration itself is free; provider usage is priced separately.",
    },
    alternatives: [],
    metadata: { orchestrator: "P0", stagePlan: "derived from selected capabilities" },
  },
  {
    id: "workflow.explainer-studio",
    type: "workflow",
    kind: "workflow",
    name: "Explainer Studio templates",
    purpose:
      "Template-driven animated explainers (Title Reveal, Bullet Points, Split Stat, Gradient Countdown) rendered by the browser renderer.",
    description:
      "Exists in-repo as browser-render templates, but the browser-renderer worker is not deployed and is not wired into the P0 orchestrator.",
    inputs: [{ name: "template fields", type: "json", required: true }],
    outputs: [{ name: "mp4", type: "video/mp4" }],
    dependencies: ["render.browser"],
    compatibility: [
      "Requires the browser-renderer worker (not deployed)",
      "Templates are HTML/CSS animation, not Video Core",
    ],
    availability: {
      available: false,
      reason:
        "Explainer Studio is rendered by the browser-renderer worker, which is not deployed or wired into the production orchestrator.",
      providers: [],
      source: "runtime",
    },
    licensing: { license: "Imagineer Labs (in-repo)", notes: "", requiresReview: false },
    hosting: {
      requirement: "browser-worker",
      notes: "services/browser-renderer + Playwright Chromium.",
    },
    pricing: {
      status: "free",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Local templates; worker unavailable.",
    },
    alternatives: ["workflow.native-production"],
    metadata: { templates: ["title-reveal", "bullet-points", "split-stat", "gradient-countdown"] },
  },
  {
    id: "workflow.cinematic-studio",
    type: "workflow",
    kind: "workflow",
    name: "Cinematic Studio templates",
    purpose:
      "Cinematic templates (Star Warp, Neon Tunnel, Particle Burst, Cinematic Title) rendered by the browser renderer.",
    description:
      "Templates are canvas 2D effects (not true 3D), rendered by the browser-renderer worker, which is not deployed or wired into the P0 orchestrator.",
    inputs: [{ name: "template fields", type: "json", required: true }],
    outputs: [{ name: "mp4", type: "video/mp4" }],
    dependencies: ["render.browser"],
    compatibility: [
      "Requires the browser-renderer worker (not deployed)",
      "Canvas 2D effects, not 3D geometry",
    ],
    availability: {
      available: false,
      reason:
        "Cinematic Studio templates are canvas 2D and depend on the browser-renderer worker, which is not deployed or wired into the production orchestrator.",
      providers: [],
      source: "runtime",
    },
    licensing: { license: "Imagineer Labs (in-repo)", notes: "", requiresReview: false },
    hosting: {
      requirement: "browser-worker",
      notes: "services/browser-renderer + Playwright Chromium.",
    },
    pricing: {
      status: "free",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Local templates; worker unavailable.",
    },
    alternatives: ["workflow.native-production"],
    metadata: {
      templates: ["star-warp", "neon-tunnel", "particle-burst", "cinematic-title"],
      note: "Canvas 2D, not true 3D.",
    },
  },
  {
    id: "workflow.quick-reel",
    type: "workflow",
    kind: "workflow",
    name: "Quick Reel",
    purpose:
      "One-click short/reel pipeline (concepts → storyboard → narration → images → connector visuals → render).",
    description:
      "A separate browser-driven product flow (quick_reels) with its own UI; it is not executed by the P0 production orchestrator.",
    inputs: [{ name: "idea", type: "text", required: true }],
    outputs: [{ name: "reel", type: "video/mp4" }],
    dependencies: ["text.generate", "audio.narration", "image.generate", "video.render"],
    compatibility: ["Quick Reel UI (quick_reels) — not the P0 blueprint orchestrator"],
    availability: {
      available: false,
      reason:
        "Quick Reel is a separate browser-driven pipeline; it is not executed by the production orchestrator.",
      providers: [],
      source: "runtime",
    },
    licensing: { license: "Imagineer Labs (in-repo)", notes: "", requiresReview: false },
    hosting: { requirement: "in-repo", notes: "apps/web Quick Reel flow." },
    pricing: {
      status: "free",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "Provider usage billed separately.",
    },
    alternatives: ["workflow.native-production"],
    metadata: { path: "apps/web/src/lib/quick-reel/service.ts" },
  },
];

function entry(input: Record<string, unknown>): CatalogueEntry {
  return catalogueEntrySchema.parse(input);
}

interface PriceRuleRow {
  provider: string;
  unit: string;
  model_pattern: string;
  input_per_million_usd: number;
  output_per_million_usd: number;
  effective_from: string;
}

async function loadPricingRules(db: DB): Promise<PriceRuleRow[]> {
  const today = new Date().toISOString().slice(0, 10);
  const { data } = await db
    .from("api_model_pricing")
    .select(
      "provider, unit, model_pattern, input_per_million_usd, output_per_million_usd, effective_from",
    )
    .lte("effective_from", today)
    .order("effective_from", { ascending: false });
  return (data ?? []).map((row) => ({
    provider: row.provider,
    unit: row.unit,
    model_pattern: row.model_pattern,
    input_per_million_usd: Number(row.input_per_million_usd),
    output_per_million_usd: Number(row.output_per_million_usd),
    effective_from: row.effective_from,
  }));
}

function pricingForModel(
  rules: PriceRuleRow[],
  provider: string,
  unit: "tokens" | "characters" | "images",
  model: string,
): CataloguePricing {
  if (unit === "images") {
    return {
      status: "unpriced",
      unit: "images",
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes:
        "Per-image pricing is not modelled in api_model_pricing; image usage is recorded unpriced.",
    };
  }
  const candidates = rules.filter((rule) => rule.provider === provider && rule.unit === unit);
  const price = findPrice(
    model,
    candidates.map((rule) => ({
      modelPattern: rule.model_pattern,
      inputPerMillionUsd: rule.input_per_million_usd,
      outputPerMillionUsd: rule.output_per_million_usd,
    })),
  );
  if (!price) {
    return {
      status: "unpriced",
      unit,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: `No api_model_pricing row matches ${provider}/${unit}/${model}. Usage is recorded unpriced in the API Hub.`,
    };
  }
  return {
    status: "configured",
    unit,
    inputPerMillionUsd: price.inputPerMillionUsd,
    outputPerMillionUsd: price.outputPerMillionUsd,
    notes: "Pricing from api_model_pricing.",
  };
}

async function buildToolEntries(db: DB, workspaceId: string): Promise<CatalogueEntry[]> {
  const registry = buildProductionRegistry(db);
  const discovered = await registry.discover({ workspaceId });
  const byId = new Map(discovered.map((item) => [item.id, item]));
  const entries: CatalogueEntry[] = [];

  const availabilityOf = (
    id: string,
  ): { availability: CapabilityAvailability; kind: string; providers: string[] } => {
    const item = byId.get(id);
    return {
      availability: item?.availability ?? {
        available: false,
        reason: `Capability "${id}" is not registered.`,
        providers: [],
      },
      kind: item?.kind ?? "text",
      providers: item?.availability.providers ?? [],
    };
  };

  for (const [id, meta] of Object.entries(TOOL_META)) {
    const live = availabilityOf(id);
    if (!byId.has(id) && !["motion.2d", "diagram.builder", "diagram.generate"].includes(id))
      continue;
    entries.push(
      entry({
        id,
        type: meta.type,
        kind: live.kind,
        name: id,
        purpose: meta.purpose,
        description: meta.description,
        inputs: meta.inputs ?? [],
        outputs: meta.outputs ?? [],
        dependencies: meta.dependencies ?? [],
        compatibility: meta.compatibility ?? [],
        availability: {
          available: live.availability.available,
          reason: live.availability.reason ?? "",
          providers: live.providers,
          source: "runtime",
        },
        licensing: meta.licensing,
        hosting: meta.hosting,
        pricing: meta.pricing,
        alternatives: meta.alternatives ?? [],
        metadata: { capability: id },
      }),
    );
  }

  // motion.2d / diagram.builder are native editing features implemented by
  // composition.assemble; their availability tracks the editing engine.
  const composition = availabilityOf("composition.assemble");
  for (const id of ["motion.2d", "diagram.builder"]) {
    const existing = entries.find((item) => item.id === id);
    if (existing) {
      existing.availability = {
        available: composition.availability.available,
        reason: composition.availability.available
          ? ""
          : (composition.availability.reason ?? "Editing engine unavailable."),
        providers: ["Video Core"],
        source: "runtime",
      };
    }
  }
  return entries;
}

function makeModelEntry(input: {
  id: string;
  name: string;
  role: "planning" | "image" | "voice";
  provider: string;
  model: string;
  connectionId: string;
  purpose: string;
  availability: CatalogueEntry["availability"];
  pricing: CataloguePricing;
  alternatives: string[];
}): CatalogueEntry {
  return entry({
    id: input.id,
    type: "model",
    kind: "model",
    name: input.name,
    purpose: input.purpose,
    description: `${input.role} model available through API Hub connection ${input.connectionId}.`,
    inputs: [
      {
        name:
          input.role === "planning"
            ? "prompt"
            : input.role === "image"
              ? "prompt/aspect"
              : "script/voice",
        type: "text",
      },
    ],
    outputs: [
      {
        name: input.role === "planning" ? "completion" : input.role === "image" ? "image" : "audio",
        type: input.role === "planning" ? "text" : input.role,
      },
    ],
    compatibility: ["Healthy API Hub connection", `role: ${input.role}`],
    availability: input.availability,
    licensing: PROVIDER_LICENSE,
    hosting: {
      requirement: "provider-api",
      notes: "Invoked through the API Hub with the workspace's encrypted key.",
    },
    pricing: input.pricing,
    alternatives: input.alternatives,
    metadata: {
      provider: input.provider,
      model: input.model,
      connectionId: input.connectionId,
      role: input.role,
      productionGrade: !isTestProviderReference({
        provider: input.provider,
        model: input.model,
        connectionId: input.connectionId,
      }),
    },
  });
}

async function buildModelEntries(db: DB, workspaceId: string): Promise<CatalogueEntry[]> {
  const rules = await loadPricingRules(db);
  const entries: CatalogueEntry[] = [];
  const seen = new Set<string>();

  // Text models: the healthy chat connections' default models (real models
  // currently usable by the Director).
  const [options, { data: connections }] = await Promise.all([
    listModelOptions(db, workspaceId),
    db.from("api_credentials").select("id, provider, label").eq("workspace_id", workspaceId),
  ]);
  const providerByConnection = new Map((connections ?? []).map((row) => [row.id, row.provider]));
  const textCandidates = options.filter(
    (option) =>
      option.connectionId !== "mock" &&
      option.status === "healthy" &&
      option.defaultModel &&
      !isTestProviderReference({
        provider: providerByConnection.get(option.connectionId) ?? option.providerName,
        entryId: option.connectionId,
        connectionId: option.connectionId,
        model: option.defaultModel,
      }),
  );
  for (const option of textCandidates) {
    const provider = providerByConnection.get(option.connectionId) ?? "openai";
    const model = option.defaultModel!;
    const id = `model:${provider}:${model}`;
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push(
      makeModelEntry({
        id,
        name: `${option.providerName} · ${model}`,
        role: "planning",
        provider,
        model,
        connectionId: option.connectionId,
        purpose: "Text model for AI Director planning, script and storyboard generation.",
        availability: { available: true, reason: "", providers: [provider], source: "runtime" },
        pricing: pricingForModel(rules, provider, "tokens", model),
        alternatives: [],
      }),
    );
  }
  // Fill alternatives for text models after collecting the ids.
  const textIds = entries
    .filter((item) => item.type === "model" && item.metadata.role === "planning")
    .map((item) => item.id);
  for (const item of entries) {
    if (item.type === "model" && item.metadata.role === "planning") {
      item.alternatives = textIds.filter((id) => id !== item.id);
    }
  }

  // Image models (live only).
  const imageModels = (await listImageModels(db, workspaceId)).filter(
    (model) =>
      model.live &&
      model.connectionId &&
      !isTestProviderReference({
        provider: model.provider,
        model: model.id,
        connectionId: model.connectionId,
      }),
  );
  const imageIds: string[] = [];
  for (const model of imageModels) {
    const id = `model:${model.provider}:${model.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    imageIds.push(id);
    entries.push(
      makeModelEntry({
        id,
        name: `${model.provider} · ${model.id}`,
        role: "image",
        provider: model.provider,
        model: model.id,
        connectionId: model.connectionId!,
        purpose: "Image model for scene visuals through Visual Asset Studio.",
        availability: {
          available: true,
          reason: "",
          providers: [model.provider],
          source: "runtime",
        },
        pricing: pricingForModel(rules, model.provider, "images", model.id),
        alternatives: [],
      }),
    );
  }
  for (const item of entries) {
    if (item.type === "model" && item.metadata.role === "image") {
      item.alternatives = imageIds.filter((id) => id !== item.id);
    }
  }

  // Voice models (one entry per healthy voice connection's default model).
  const voiceConnections = await listVoiceConnections(db, workspaceId);
  const voiceIds: string[] = [];
  for (const connection of voiceConnections) {
    if (connection.status !== "healthy" && connection.status !== "untested") continue;
    const provider = connection.connectionProvider ?? "mock";
    const model = connection.defaultModelId;
    // Mock/test providers are not production capabilities and are kept out of
    // the production catalogue entirely.
    if (
      connection.id === "mock" ||
      isTestProviderReference({
        provider,
        model,
        connectionId: connection.id,
      })
    ) {
      continue;
    }
    const id = `model:${provider}:${model}`;
    if (seen.has(id)) continue;
    seen.add(id);
    voiceIds.push(id);
    entries.push(
      makeModelEntry({
        id,
        name: `${connection.providerName} · ${model}`,
        role: "voice",
        provider,
        model,
        connectionId: connection.id,
        purpose: "Voice model for narration and dialogue synthesis through the Voice Engine.",
        availability: { available: true, reason: "", providers: [provider], source: "runtime" },
        pricing: pricingForModel(rules, provider, "characters", model),
        alternatives: [],
      }),
    );
  }
  for (const item of entries) {
    if (item.type === "model" && item.metadata.role === "voice") {
      item.alternatives = voiceIds.filter((id) => id !== item.id);
    }
  }
  return entries;
}

async function buildSkillEntries(
  db: DB,
  workspaceId: string,
  evaluations: Map<string, string>,
): Promise<CatalogueEntry[]> {
  const skills = await listSkills(db, workspaceId);
  return skills.map((skill) => {
    const id = `skill:${skill.id}`;
    const isBuiltin = skill.source === "builtin";
    const evaluationStatus = evaluations.get(id);
    let available = true;
    let reason = "";
    if (!isBuiltin) {
      if (evaluationStatus === "approved") {
        available = true;
      } else if (evaluationStatus === "rejected") {
        available = false;
        reason = "Capability evaluation rejected this skill; it is not available for selection.";
      } else {
        available = false;
        reason =
          "Requires capability evaluation approval before it can be selected (status: pending).";
      }
    }
    const license = isBuiltin
      ? {
          license: "Built-in Imagineer skill (in-repo)",
          notes: "Shipped with the platform.",
          requiresReview: false,
        }
      : skill.source === "analysis"
        ? {
            license: "Derived from a reference video analysis — rights unconfirmed",
            notes: "Confirm rights before reuse.",
            requiresReview: true,
          }
        : {
            license: "Workspace-provided content — license unknown",
            notes: "Rights/licensing are the workspace's responsibility.",
            requiresReview: true,
          };
    return entry({
      id,
      type: "skill",
      kind: "skill",
      name: `${skill.name} (${skill.kind})`,
      purpose: skill.description ?? `Reusable ${skill.kind} skill.`,
      description: `Skill Library ${skill.kind} (${skill.source}); injected as prompt guidance only, never executed as code.`,
      inputs: [{ name: "brief/topic", type: "text", required: true }],
      outputs: [{ name: "creative guidance", type: "text" }],
      dependencies: ["text.generate"],
      compatibility: [skill.kind, skill.platform ? `platform: ${skill.platform}` : "any platform"],
      availability: {
        available,
        reason,
        providers: [],
        source: isBuiltin ? "static" : "evaluation",
      },
      licensing: license,
      hosting: {
        requirement: "prompt-only",
        notes: "No code execution; content becomes planning guidance.",
      },
      pricing: {
        status: "free",
        unit: null,
        inputPerMillionUsd: null,
        outputPerMillionUsd: null,
        notes: "Prompt guidance only.",
      },
      alternatives: [],
      metadata: {
        skillId: skill.id,
        skillKind: skill.kind,
        source: skill.source,
        tags: skill.tags,
        platform: skill.platform,
        evaluationStatus: evaluationStatus ?? (isBuiltin ? "builtin" : "pending"),
      },
    });
  });
}

async function buildIntegrationEntries(
  db: DB,
  workspaceId: string,
  evaluations: Map<string, string>,
): Promise<CatalogueEntry[]> {
  const connectors = await listConnectors(db, workspaceId);
  const entries: CatalogueEntry[] = [];
  for (const connector of connectors) {
    const id = `connector:${connector.id}`;
    const evaluationStatus = evaluations.get(id) ?? "pending";
    const baseReason =
      connector.status === "error"
        ? `Connector is in an error state${connector.lastError ? `: ${connector.lastError}` : ""}.`
        : !connector.enabled
          ? "Connector is disabled."
          : evaluationStatus !== "approved"
            ? `Requires capability evaluation approval before activation (status: ${evaluationStatus}).`
            : "Approved for review, but MCP tool invocation is not wired into the production orchestrator yet.";
    const tools = connector.tools.length > 0 ? connector.tools : [];
    for (const tool of tools.slice(0, 25)) {
      entries.push(
        entry({
          id: `integration:${connector.id}:${tool.name}`,
          type: "integration",
          kind: "integration",
          name: `${connector.name} · ${tool.name}`,
          purpose:
            tool.description ||
            connector.description ||
            `MCP tool ${tool.name} on connector ${connector.name}.`,
          description: `External MCP integration (${connector.kind}). Evaluated statically; never executed automatically. Connector status: ${connector.status}.`,
          inputs: [
            { name: "tool arguments", type: "json", description: "Per the MCP tool input schema." },
          ],
          outputs: [
            {
              name: "tool result",
              type: "json",
              description: "Untrusted tool output text/files/images.",
            },
          ],
          dependencies: [],
          compatibility: [
            "Requires a running render worker with connectors enabled",
            `Transport: ${connector.kind}`,
          ],
          availability: {
            available: false,
            reason: baseReason,
            providers: [],
            source: "evaluation",
          },
          licensing: {
            license: "Unknown — confirm the MCP server/package license before activation",
            notes: "Connector records do not carry license metadata.",
            requiresReview: true,
          },
          hosting: {
            requirement: "external-mcp",
            notes: "MCP server runs on the render worker host (stdio) or is called over HTTP.",
          },
          pricing: {
            status: "unknown",
            unit: null,
            inputPerMillionUsd: null,
            outputPerMillionUsd: null,
            notes: "External integration costs depend on the provider and are not modelled.",
          },
          alternatives: [],
          metadata: {
            connectorId: connector.id,
            connectorName: connector.name,
            connectorKind: connector.kind,
            toolName: tool.name,
            evaluationStatus,
          },
        }),
      );
    }
  }
  return entries;
}

/** Builds the unified live catalogue for a workspace. */
export async function loadCapabilityCatalogue(
  db: DB,
  workspaceId: string,
): Promise<CapabilityCatalogue> {
  const { data: evaluations } = await db
    .from("capability_evaluations")
    .select("target_type, target_id, status")
    .eq("workspace_id", workspaceId);
  const evaluationMap = new Map<string, string>();
  for (const row of evaluations ?? []) {
    evaluationMap.set(`${row.target_type}:${row.target_id}`, row.status);
  }
  // Connector catalogue keys use `connector:<id>` (same as `${target_type}:${target_id}`).
  const [tools, models, skills, integrations] = await Promise.all([
    buildToolEntries(db, workspaceId),
    buildModelEntries(db, workspaceId),
    buildSkillEntries(db, workspaceId, evaluationMap),
    buildIntegrationEntries(db, workspaceId, evaluationMap),
  ]);
  const workflows = WORKFLOW_ENTRIES.map((workflow) => entry(workflow));
  // Native workflow availability tracks the orchestrator's core engines.
  const native = workflows.find((item) => item.id === "workflow.native-production");
  if (native) {
    const required = [
      "text.generate",
      "composition.assemble",
      "video.render",
      "qa.verify",
      "delivery.package",
    ];
    const unavailable = tools.filter(
      (item) => required.includes(item.id) && !item.availability.available,
    );
    if (unavailable.length > 0) {
      native.availability = {
        available: false,
        reason: `Core engine unavailable: ${unavailable.map((item) => `${item.id} (${item.availability.reason})`).join("; ")}`,
        providers: [],
        source: "runtime",
      };
    }
  }
  const typeOrder: CatalogueEntryType[] = [
    "engine",
    "tool",
    "skill",
    "model",
    "integration",
    "workflow",
  ];
  const entries = [...tools, ...skills, ...models, ...integrations, ...workflows].sort((a, b) => {
    const typeDiff = typeOrder.indexOf(a.type) - typeOrder.indexOf(b.type);
    if (typeDiff !== 0) return typeDiff;
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
  const counts: Record<CatalogueEntryType, number> = {
    engine: 0,
    tool: 0,
    skill: 0,
    model: 0,
    integration: 0,
    workflow: 0,
  };
  for (const item of entries) counts[item.type] += 1;
  return {
    entries,
    byId: new Map(entries.map((item) => [item.id, item])),
    counts,
    loadedAt: new Date().toISOString(),
  };
}

/** Compact catalogue description for the AI Director prompt. */
export function cataloguePrompt(catalogue: CapabilityCatalogue): string {
  return catalogue.entries
    .map((item) => {
      const availability = item.availability.available
        ? "AVAILABLE"
        : `UNAVAILABLE (${item.availability.reason || "not available"})`;
      const pricing =
        item.pricing.status === "free"
          ? "free/local"
          : item.pricing.status === "configured"
            ? `priced (${item.pricing.unit})`
            : item.pricing.status === "unpriced"
              ? "unpriced"
              : "cost unknown";
      const alternatives =
        item.alternatives.length > 0 ? `; alternatives: ${item.alternatives.join(", ")}` : "";
      const role = typeof item.metadata.role === "string" ? `; role: ${item.metadata.role}` : "";
      return `- ${item.id} [${item.type}/${item.kind}] ${item.name}${role} — ${item.purpose} — ${availability}; hosting: ${item.hosting.requirement}; licensing: ${item.licensing.license}; pricing: ${pricing}${alternatives}`;
    })
    .join("\n");
}
