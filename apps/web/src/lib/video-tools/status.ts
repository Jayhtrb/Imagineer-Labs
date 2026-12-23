import "server-only";

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Video Tools & Guides — live install + wiring status for the toolchain the
 * app can use to create videos. "Installed" is probed on the host running this
 * Next.js server (worker hosts may carry their own copies of FFmpeg/Chromium);
 * "Wired" reflects the implementation in this repository.
 */

export type VideoToolState = "ready" | "wired-not-detected" | "installed-setup" | "not-integrated";
export type VideoToolGroup = "browser" | "render" | "external" | "not-integrated";

export interface VideoToolLink {
  label: string;
  href: string;
}

export interface VideoTool {
  id: string;
  name: string;
  group: VideoToolGroup;
  tagline: string;
  description: string;
  license: string;
  version: string | null;
  installed: boolean;
  installedDetail: string;
  wired: boolean;
  wiring: string;
  state: VideoToolState;
  stateLabel: string;
  packageToken?: string;
  usedBy: string[];
  steps: string[];
  snippet?: { label: string; code: string };
  links: VideoToolLink[];
  notes?: string[];
}

function findRepoRoot(): string {
  const candidates = [process.cwd(), resolve(process.cwd(), ".."), resolve(process.cwd(), "../..")];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "pnpm-workspace.yaml"))) return candidate;
  }
  return process.cwd();
}

const ROOT = findRepoRoot();

function readPackageVersion(relPath: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(ROOT, relPath), "utf8")) as { version?: unknown };
    return typeof raw.version === "string" ? raw.version : null;
  } catch {
    return null;
  }
}

function run(command: string, args: string[], timeout = 2500): string | null {
  const result = spawnSync(command, args, { encoding: "utf8", timeout });
  if (result.error || result.status !== 0) return null;
  const output = `${result.stdout ?? ""}`.trim();
  return output || null;
}

function findOnPath(binary: string): string | null {
  const found = run("which", [binary]);
  return found && found.startsWith("/") ? found.split("\n")[0]! : null;
}

function ffmpegProbe(): { installed: boolean; version: string | null; detail: string } {
  const path = findOnPath("ffmpeg");
  if (!path)
    return {
      installed: false,
      version: null,
      detail: "ffmpeg was not found on PATH for this app host.",
    };
  const output = run("ffmpeg", ["-version"]);
  const match = output ? /ffmpeg version (\S+)/.exec(output) : null;
  const version = match?.[1] ?? null;
  return {
    installed: true,
    version,
    detail: `${path}${version ? ` · ffmpeg ${version}` : ""}`,
  };
}

function chromiumProbe(): { installed: boolean; detail: string } {
  const configured = process.env.CHROMIUM_PATH || process.env.STUDIO_CHROME;
  if (configured && existsSync(configured)) return { installed: true, detail: configured };
  const cacheRoots = [
    join(homedir(), "Library/Caches/ms-playwright"),
    join(homedir(), ".cache/ms-playwright"),
    "/opt/pw-browsers",
  ];
  for (const root of cacheRoots) {
    if (!existsSync(root)) continue;
    try {
      const entries = readdirSync(root).filter(
        (entry) => entry.startsWith("chromium") || entry.startsWith("chromium_headless_shell"),
      );
      if (entries.length > 0)
        return {
          installed: true,
          detail: `${join(root, entries[0]!)} (${entries.length} browser bundle${entries.length === 1 ? "" : "s"})`,
        };
    } catch {
      // ignore unreadable cache dirs
    }
  }
  return {
    installed: false,
    detail:
      "No Playwright Chromium bundle found in the usual cache locations. Set CHROMIUM_PATH for the browser worker.",
  };
}

function blenderProbe(): { installed: boolean; version: string | null; detail: string } {
  const binary = findOnPath("blender");
  const appPath = "/Applications/Blender.app";
  const installed = Boolean(binary) || existsSync(appPath);
  let version: string | null = null;
  try {
    const caskRoot = "/usr/local/Caskroom/blender";
    if (existsSync(caskRoot)) {
      const versions = readdirSync(caskRoot)
        .filter((entry) => /^\d/.test(entry))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      if (versions.length > 0) version = versions[versions.length - 1]!;
    }
  } catch {
    // ignore
  }
  if (installed) {
    return {
      installed: true,
      version,
      detail: `${binary ?? appPath}${version ? ` · Blender ${version}` : ""} (installed; not started by the web app)`,
    };
  }
  return {
    installed: false,
    version: null,
    detail:
      "Blender was not found on this host. Install it from blender.org or Homebrew (`brew install --cask blender`).",
  };
}

function packagePresent(names: string[]): string | null {
  const roots = [
    join(ROOT, "node_modules"),
    join(ROOT, "apps/web/node_modules"),
    join(ROOT, "services/browser-renderer/node_modules"),
  ];
  for (const root of roots) {
    for (const name of names) {
      if (existsSync(join(root, name, "package.json"))) return join(root, name, "package.json");
    }
  }
  return null;
}

const BROWSER_WORKER_START = `# Browser scenes: Playwright Chromium captures frames, FFmpeg encodes the MP4
cd services/browser-renderer && pnpm start      # needs .env + CHROMIUM_PATH/FFMPEG_PATH

# Composition renders + production final renders (FFmpeg + resvg)
cd services/render-worker && pnpm start         # needs .env with SUPABASE_SERVICE_ROLE_KEY`;

export async function getVideoTools(): Promise<VideoTool[]> {
  const ffmpeg = ffmpegProbe();
  const chromium = chromiumProbe();
  const playwrightVersion =
    readPackageVersion("services/browser-renderer/node_modules/playwright/package.json") ??
    readPackageVersion("node_modules/.pnpm/playwright@1.49.0/node_modules/playwright/package.json");
  const blink = blenderProbe();
  const remotionPath = packagePresent(["remotion", "@remotion/cli"]);
  const motionCanvasPath = packagePresent(["@motion-canvas/core", "@motion-canvas/2d"]);
  const remotionVersion = remotionPath
    ? (() => {
        try {
          return (
            (JSON.parse(readFileSync(remotionPath, "utf8")) as { version?: string }).version ?? null
          );
        } catch {
          return null;
        }
      })()
    : null;
  const motionCanvasVersion = motionCanvasPath
    ? (() => {
        try {
          return (
            (JSON.parse(readFileSync(motionCanvasPath, "utf8")) as { version?: string }).version ??
            null
          );
        } catch {
          return null;
        }
      })()
    : null;

  const threeVersion = readPackageVersion("vendor/studio/three/package.json") ?? "0.160.0";
  const gsapVersion = readPackageVersion("vendor/wave1/gsap/package.json") ?? "3.15.0";
  const pixiVersion = readPackageVersion("vendor/studio/pixi/package.json");
  const animeVersion = readPackageVersion("vendor/studio/anime/package.json");

  const browserRuntimePresent = (file: string) =>
    existsSync(join(ROOT, "apps/web/src/lib/browser-studio/vendor", file));

  const tools: VideoTool[] = [
    // ── Browser animation runtimes (inlined into Browser Studio scenes) ──
    {
      id: "three",
      name: "Three.js",
      group: "browser",
      tagline: "Real-time 3D scenes on WebGL",
      description:
        "WebGL 3D engine for procedural worlds, product shots and camera-driven scenes. It also powers the four Cinematic Scene Studio environments.",
      license: "MIT",
      version: threeVersion,
      installed:
        browserRuntimePresent("three-runtime.ts") &&
        existsSync(join(ROOT, "vendor/studio/three/three.module.min.js")),
      installedDetail: `Vendored at vendor/studio/three (three@${threeVersion}); inlined into Browser Studio documents as window.THREE.`,
      wired: true,
      wiring:
        "Browser Studio package `three` → window.THREE. Cinematic Scene Studio runs its own vendored Three.js runtime for the four 3D worlds, post-processing and deterministic frames.",
      state: "ready",
      stateLabel: "Ready",
      packageToken: "three",
      usedBy: [
        "AI Browser Studio",
        "Cinematic Scene Studio",
        "Quick 2D Cinematic templates",
        "Production scene clips",
      ],
      steps: [
        "Open AI Browser Studio (/studio/browser) and create a project (or open a template).",
        'Describe a 3D idea, or edit the JS tab and use window.THREE directly. A scene that needs Three.js declares packages: ["three"].',
        "Create one WebGLRenderer, update the scene as a pure function of seconds/progress inside STUDIO.onFrame, and call renderer.render(scene, camera) there — no own rAF loop.",
        "Preview, save a version, capture a preview, then render a clip. For a reference-driven 3D world, use Cinematic Studio (/cinematic) instead.",
      ],
      snippet: {
        label: "Three.js inside Browser Studio (window.THREE)",
        code: `const S = window.STUDIO;
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("stage"), antialias: true });
renderer.setPixelRatio(1);
renderer.setSize(S.width, S.height, false);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, S.width / S.height, 0.1, 100);
camera.position.z = 4;
const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshNormalMaterial());
scene.add(mesh);
S.onFrame((seconds, progress) => {
  mesh.rotation.y = progress * Math.PI * 2;
  renderer.render(scene, camera);
});`,
      },
      links: [
        { label: "Open AI Browser Studio", href: "/studio/browser" },
        { label: "Open Cinematic Studio", href: "/cinematic" },
      ],
      notes: [
        "WebGL in headless Chromium uses SwiftShader; keep geometry counts modest. Probe WebGL or fall back to Canvas2D/SVG if a host lacks it.",
        "Cinematic Scene Studio is the fastest path to a filmic 3D scene from a reference image or idea.",
      ],
    },
    {
      id: "gsap",
      name: "GSAP",
      group: "browser",
      tagline: "Timeline-grade motion and easing",
      description:
        "GreenSock animation platform for precise timelines, staggers and easing. The Browser Studio runtime seeks GSAP timelines automatically every frame.",
      license:
        "GreenSock standard license (no-charge; review the terms for competing visual builders)",
      version: gsapVersion,
      installed: existsSync(
        join(ROOT, "apps/web/src/lib/production/creative-engines/vendor/gsap-runtime.ts"),
      ),
      installedDetail: `Vendored GSAP ${gsapVersion} (vendor/wave1/gsap/gsap.min.js); inlined into Browser Studio documents as window.gsap.`,
      wired: true,
      wiring:
        "Browser Studio package `gsap` → window.gsap. Every window.__timelines entry is sought to the frame's seconds before onFrame runs; Quick 2D cinematic templates and Browser Studio templates use it.",
      state: "ready",
      stateLabel: "Ready",
      packageToken: "gsap",
      usedBy: ["AI Browser Studio", "Quick 2D Cinematic templates", "Browser Studio templates"],
      steps: [
        'In AI Browser Studio, ask for GSAP motion (or edit a template that already uses it); include "gsap" in packages.',
        "Create paused timelines with gsap.timeline({ paused: true }), register them on window.__timelines, and set the t=0 state explicitly.",
        "Do not call play(), ticker or ScrollTrigger — the runtime seeks timelines on every preview frame and every render frame.",
        "Preview, capture and render the clip on the browser worker.",
      ],
      snippet: {
        label: "GSAP paused timeline (auto-seeked by the Studio runtime)",
        code: `const S = window.STUDIO;
const box = document.getElementById("box");
window.__timelines = window.__timelines || {};
const tl = gsap.timeline({ paused: true });
tl.fromTo(box, { x: -80, opacity: 0 }, { x: 0, opacity: 1, duration: 1, ease: "power3.out" }, 0);
tl.to(box, { scale: 1.08, duration: Math.max(0.2, S.duration - 1), ease: "sine.inOut" }, 1);
window.__timelines.main = tl;
// Studio seeks every registered timeline to seconds on each frame.`,
      },
      links: [{ label: "Open AI Browser Studio", href: "/studio/browser" }],
      notes: [
        "GSAP's licence is not MIT; the repo already vendors 3.15.0 and the existing evaluation notes a legal review for competing visual builders. Keep that in mind for commercial redistribution.",
      ],
    },
    {
      id: "pixi",
      name: "PixiJS",
      group: "browser",
      tagline: "Fast 2D/WebGL scene graphs",
      description:
        "WebGL 2D renderer for sprites, particles, graphics and text — a strong fit for polished 2D motion and stylised worlds. Newly wired into Browser Studio.",
      license: "MIT",
      version: pixiVersion,
      installed:
        browserRuntimePresent("pixi-runtime.ts") &&
        existsSync(join(ROOT, "vendor/studio/pixi/pixi.min.js")),
      installedDetail: `Vendored pixi.js@${pixiVersion} (vendor/studio/pixi); inlined into Browser Studio documents as window.PIXI when the scene requests the pixi package.`,
      wired: true,
      wiring:
        "Browser Studio package `pixi` → window.PIXI (browser UMD build). Declared in the builder allowlist, the AI agent's package schema/prompt and the HTML runtime injection; verified rendering deterministically in headless Chromium.",
      state: "ready",
      stateLabel: "Ready",
      packageToken: "pixi",
      usedBy: ["AI Browser Studio (package `pixi`)"],
      steps: [
        'Open AI Browser Studio → create a project. Describe the 2D idea and mention PixiJS/WebGL particles, or edit the JS tab yourself; declare "pixi" in packages.',
        "Create one PIXI.Application on a canvas sized STUDIO.width × STUDIO.height with autoStart:false, sharedTicker:false and preserveDrawingBuffer:true; stop/ignore its ticker.",
        "Update positions/graphics as a pure function of seconds/progress inside STUDIO.onFrame and call app.renderer.render(app.stage).",
        "Preview the project and render a clip; frames are deterministic and the runtime stays inline/CSP-safe. Fall back to Canvas2D/SVG if WebGL is unavailable.",
      ],
      snippet: {
        label: "PixiJS inside Browser Studio (window.PIXI)",
        code: `const S = window.STUDIO;
const app = new PIXI.Application({
  view: document.getElementById("stage"), width: S.width, height: S.height,
  backgroundAlpha: 0, antialias: true, autoStart: false, sharedTicker: false,
  preserveDrawingBuffer: true, resolution: 1,
});
app.ticker.stop();
const dot = new PIXI.Graphics().beginFill(0xff6b35).drawCircle(0, 0, 80).endFill();
app.stage.addChild(dot);
S.onFrame((seconds, progress) => {
  dot.x = S.width * (0.25 + progress * 0.5);
  dot.y = S.height * 0.5;
  app.renderer.render(app.stage);
});`,
      },
      links: [{ label: "Open AI Browser Studio", href: "/studio/browser" }],
      notes: [
        "PixiJS v7 is vendored deliberately: its synchronous Application and browser UMD build fit the deterministic frame protocol. No CDN request is made.",
        "Rebuild embedded runtime: node scripts/studio/build-runtimes.mjs (vendor sources live in vendor/studio/pixi).",
      ],
    },
    {
      id: "anime",
      name: "Anime.js",
      group: "browser",
      tagline: "Lightweight timeline animation",
      description:
        "Small, expressive animation engine for DOM, SVG, Canvas and plain objects. Newly wired into Browser Studio as a deterministic, seekable timeline runtime.",
      license: "MIT",
      version: animeVersion,
      installed:
        browserRuntimePresent("anime-runtime.ts") &&
        existsSync(join(ROOT, "vendor/studio/anime/anime.umd.min.js")),
      installedDetail: `Vendored animejs@${animeVersion} (vendor/studio/anime); inlined into Browser Studio documents as window.anime when the scene requests the anime package.`,
      wired: true,
      wiring:
        "Browser Studio package `anime` → window.anime (v5 UMD). Declared in the builder allowlist, AI agent schema/prompt and runtime injection; verified with paused timelines sought inside STUDIO.onFrame in headless Chromium.",
      state: "ready",
      stateLabel: "Ready",
      packageToken: "anime",
      usedBy: ["AI Browser Studio (package `anime`)"],
      steps: [
        'Open AI Browser Studio → new project. Ask for Anime.js animation (staggered type, SVG draw, counters, kinetic layout) or edit the JS tab; declare "anime" in packages.',
        "Create timelines with autoplay:false: const tl = anime.createTimeline({ autoplay: false }); tl.add(target, { x: [0, 80], opacity: [0, 1], duration: 800 }, 0).",
        "Inside STUDIO.onFrame call tl.seek(seconds * 1000). Do not call play() or rely on wall-clock time; use seeded/fixed values instead of Math.random.",
        "Preview and render the clip on the browser worker.",
      ],
      snippet: {
        label: "Anime.js v5 paused timeline (seeked inside onFrame)",
        code: `const S = window.STUDIO;
const tl = anime.createTimeline({ autoplay: false, defaults: { ease: "outExpo", duration: 800 } });
tl.add("#title", { x: [-80, 0], opacity: [0, 1] }, 0);
tl.add("#bar", { scaleX: [0.1, 1], duration: 1400 }, 200);
S.onFrame((seconds) => tl.seek(seconds * 1000));`,
      },
      links: [{ label: "Open AI Browser Studio", href: "/studio/browser" }],
      notes: [
        "Anime.js v5 API differs from v3 (createTimeline/animate instead of anime.timeline). The vendored global is window.anime.",
        "Rebuild embedded runtime: node scripts/studio/build-runtimes.mjs (vendor sources live in vendor/studio/anime).",
      ],
    },
    // ── Render + capture stack ──
    {
      id: "ffmpeg",
      name: "FFmpeg",
      group: "render",
      tagline: "Encoding, muxing, mixing and probing",
      description:
        "Turns rendered frames and audio into MP4 deliverables, mixes narration/music, burns or muxes subtitles, probes media and assembles production finals.",
      license: "LGPL/GPL (depends on the build)",
      version: ffmpeg.version,
      installed: ffmpeg.installed,
      installedDetail: ffmpeg.detail,
      wired: true,
      wiring:
        "Used by services/render-worker (native composition renders + production final/mixed assembly), services/browser-renderer (frame sequence → H.264 MP4), packages/video-renderer (SVG/resvg → ffmpeg), and audio/video probing + keyframe extraction.",
      state: ffmpeg.installed ? "ready" : "wired-not-detected",
      stateLabel: ffmpeg.installed ? "Ready" : "Wired · not detected on this host",
      usedBy: [
        "Renders",
        "Cinematic Scene Studio final clips",
        "AI Browser Studio clips",
        "Quick 2D Cinematic renders",
        "Productions / Autopilot final videos",
        "Video Analyzer",
      ],
      steps: [
        "No direct FFmpeg UI is needed: every video surface (Renders, Cinematic Studio, AI Browser Studio, Quick Reel, Productions) ends in an FFmpeg encode.",
        "Run the workers that own FFmpeg on their host: services/render-worker for compositions/productions and services/browser-renderer for browser scenes.",
        "Use Renders → Storage cleanup to remove old outputs and free workspace storage; production final MP4s are listed there too.",
        "For custom needs, use the render-worker/mixed-assembly code or call ffmpeg CLI against files you export yourself.",
      ],
      snippet: { label: "Start the FFmpeg-backed workers", code: BROWSER_WORKER_START },
      links: [
        { label: "Open Renders", href: "/renders" },
        { label: "Open Productions", href: "/productions" },
        { label: "Storage cleanup", href: "/renders?tab=storage" },
      ],
      notes: [
        "FFmpeg is detected on the app server host; in a deployed split setup it must be installed on the render/browser worker hosts instead. Worker .env files need SUPABASE_SERVICE_ROLE_KEY and the paths in docs/SETUP.md.",
      ],
    },
    {
      id: "playwright",
      name: "Playwright",
      group: "render",
      tagline: "Headless Chromium capture for browser scenes",
      description:
        "Drives an isolated headless Chromium to load self-contained HTML scenes, dispatch deterministic imagineer:frame events, capture PNG frames and inspect pages.",
      license: "Apache-2.0",
      version: playwrightVersion,
      installed: Boolean(playwrightVersion) && chromium.installed,
      installedDetail: `${playwrightVersion ? `playwright@${playwrightVersion}` : "Playwright not found"} · Chromium: ${chromium.detail}`,
      wired: true,
      wiring:
        "Used by services/browser-renderer (openScenePage/renderBrowserScene) that powers AI Browser Studio previews/clips, Cinematic Studio quick templates, Cinematic Scene Studio, HyperFrames scenes, production browser scene clips and studio inspection screenshots.",
      state: playwrightVersion && chromium.installed ? "ready" : "wired-not-detected",
      stateLabel:
        playwrightVersion && chromium.installed ? "Ready" : "Wired · not detected on this host",
      usedBy: [
        "AI Browser Studio previews/clips",
        "Cinematic Scene Studio",
        "Quick 2D Cinematic renders",
        "HyperFrames scenes",
        "Production browser clips",
      ],
      steps: [
        "Run the browser worker on a host with Playwright + Chromium + FFmpeg (services/browser-renderer, pnpm start).",
        "Preview scenes in the app (live rAF mode) or render deterministic clips — the worker captures frames via Playwright screenshots in the same sandboxed pipeline.",
        "Scenes must be self-contained: no external URLs/imports; all assets inline. Keep the page under the 9.5 MB Browser Studio limit.",
        "For custom scenes, use AI Browser Studio (/studio/browser) with HTML/CSS/JS + Three.js, GSAP, PixiJS, Anime.js or React.",
      ],
      snippet: {
        label: "Playwright browser worker launch (macOS cache example)",
        code: `# .env for services/browser-renderer
# SUPABASE_URL=...  SUPABASE_SERVICE_ROLE_KEY=...
# CHROMIUM_PATH=$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-x64/chrome-headless-shell
# FFMPEG_PATH=/usr/local/bin/ffmpeg  FFPROBE_PATH=/usr/local/bin/ffprobe
cd services/browser-renderer && pnpm start`,
      },
      links: [
        { label: "Open AI Browser Studio", href: "/studio/browser" },
        { label: "Open Cinematic Studio", href: "/cinematic" },
      ],
      notes: [
        "WebGL in headless Chromium runs through SwiftShader (software); 3D clips render slowly at 1080p. Preview first, then render at the needed quality.",
      ],
    },
    // ── Installed external tool with an existing connector path ──
    {
      id: "blender",
      name: "Blender",
      group: "external",
      tagline: "3D modelling and offline rendering",
      description:
        "Full 3D creation suite for modelling, animation and rendering. Installed on this machine, but it is not embedded in the video renderer; it plugs in through the existing MCP Connectors path.",
      license: "GPL-3.0-or-later (Blender); Blender MCP server GPL-3.0+ from v2.4.0",
      version: blink.version,
      installed: blink.installed,
      installedDetail: blink.detail,
      wired: false,
      wiring:
        "No embedded engine. Connectors (/connectors) can register an MCP server such as `blender-mcp`; connector tool calls execute on the worker host and can save image outputs to the Asset Library. Blender is not called for direct MP4 rendering.",
      state: blink.installed ? "installed-setup" : "not-integrated",
      stateLabel: blink.installed
        ? "Installed · connector setup"
        : "Not installed · connector setup",
      usedBy: [
        "Connectors (MCP) — when you register blender-mcp",
        "Asset Library (save rendered stills)",
      ],
      steps: [
        "In Blender (GUI), install/enable the BlenderMCP add-on and start its local server (default 127.0.0.1:9876). Blender must run on the same host as the worker that executes connectors.",
        "In Imagineer open Connectors → Add MCP server: transport stdio, command `uvx` (or your installed Python/CLI), args `blender-mcp`, and env BLENDER_HOST=127.0.0.1 / BLENDER_PORT=9876.",
        "Run Discover tools and inspect the cached list (get_scene_info, execute_blender_code, asset tools, …).",
        "Call a tool with a JSON argument object; save image/GLB outputs to the Asset Library. For video, render a still or frame sequence in Blender and use the rendered images in Quick Reel/Productions (the native timeline consumes images/video clips, not GLB geometry).",
      ],
      snippet: {
        label: "Connector fields for Blender MCP (docs/CONNECTORS.md)",
        code: `Transport: stdio
Command:   uvx
Args:      blender-mcp
Env:       BLENDER_HOST=127.0.0.1
           BLENDER_PORT=9876

# Blender side: enable the BlenderMCP add-on and start its server
# (same machine as the connector worker; default port 9876)`,
      },
      links: [
        { label: "Open Connectors", href: "/connectors" },
        { label: "Open Assets", href: "/assets" },
      ],
      notes: [
        "Blender MCP is GPL-3.0+ and exposes `execute_blender_code` — arbitrary Python inside Blender with an unauthenticated local socket. Use only on a trusted local worker.",
        "The Blender binary is installed, but launching it from this non-interactive server context hung; the web app never starts Blender itself.",
        "True GLB/3D geometry layers in compositions are not a current renderer capability; use rendered stills/sequences or browser WebGL scenes.",
      ],
    },
    // ── Evaluated but deliberately not integrated ──
    {
      id: "remotion",
      name: "Remotion",
      group: "not-integrated",
      tagline: "React-based programmatic video",
      description:
        "A React framework for making videos with code and a Node renderer. It is not installed or wired into Imagineer: the repo's engine evaluation rejected adding it as a second pipeline and its licence requires a paid company licence for larger commercial teams.",
      license:
        "Remotion License (free for individuals/non-profits/companies ≤3 employees; other commercial use needs a company licence)",
      version: remotionVersion,
      installed: Boolean(remotionPath),
      installedDetail: remotionPath
        ? `Found at ${remotionPath}`
        : "Not installed in this repository. Not added deliberately (licence + duplicate pipeline).",
      wired: false,
      wiring:
        "Not wired to the app or workers. The native SVG→resvg→FFmpeg renderer and the Browser Studio (Chromium→FFmpeg) are the two supported in-app pipelines.",
      state: "not-integrated",
      stateLabel: "Not integrated",
      usedBy: [],
      steps: [
        "Only if you have an appropriate Remotion licence: create a standalone Remotion project outside Imagineer (`npx create-video@latest`) and render there (`npx remotion render <Composition> out/video.mp4`).",
        "The resulting MP4 is not directly uploadable into Imagineer's timeline today. Keep using Imagineer's built-in Browser Studio / Cinematic / Video Core pipelines for in-app videos, or add a future licensed Remotion worker as a deliberate engine-seam project.",
        "If your team has a Remotion company licence and you want it as an official engine, add a Node worker behind the engine seam in packages/video-renderer/src/engines.ts — do not add a parallel ad-hoc pipeline.",
      ],
      snippet: {
        label: "Standalone Remotion (outside Imagineer; requires a suitable licence)",
        code: `npx create-video@latest my-remotion-video
cd my-remotion-video
npx remotion render src/index.ts MyComposition out/video.mp4`,
      },
      links: [{ label: "Open AI Browser Studio (supported alternative)", href: "/studio/browser" }],
      notes: [
        "Existing evaluation: docs/MOTION_ENGINE_EVALUATION.md and docs/ENGINE_INTEGRATION.md. Licence: remotion.pro/license. Not installed by this task.",
      ],
    },
    {
      id: "motion-canvas",
      name: "Motion Canvas",
      group: "not-integrated",
      tagline: "TypeScript animation with a browser editor",
      description:
        "A TypeScript-first animation framework with a Vite dev-server editor. It has no Node renderer; the existing engine seam registers it as unavailable, so it is not installed or wired into the app.",
      license: "MIT core; @motion-canvas/ffmpeg exporter is GPLv3 and bundles GPL ffmpeg-static",
      version: motionCanvasVersion,
      installed: Boolean(motionCanvasPath),
      installedDetail: motionCanvasPath
        ? `Found at ${motionCanvasPath}`
        : "Not installed in this repository. Not added deliberately (no Node renderer; GPLv3 exporter; Vite + browser requirement).",
      wired: false,
      wiring:
        "Registered as an unavailable RenderEngine in packages/video-renderer/src/engines.ts (`motion-canvas`, available:false). No worker, package or UI path is enabled.",
      state: "not-integrated",
      stateLabel: "Not integrated",
      usedBy: [],
      steps: [
        "Standalone only: scaffold with the official template (`npm init @motion-canvas@latest`), run the Vite dev server (`npm start`) and export from the browser editor; keep the GPLv3 exporter obligations in mind.",
        "It cannot run in the existing FFmpeg-only composition worker: Motion Canvas needs a real Chromium page plus a Vite dev server per job, and its ffmpeg exporter is GPLv3.",
        "For in-app motion, use Browser Studio (GSAP/Anime.js/PixiJS/Three.js) or native compositions; a future Chromium sidecar could implement the engine seam intentionally.",
      ],
      snippet: {
        label: "Standalone Motion Canvas (outside Imagineer)",
        code: `npm init @motion-canvas@latest
cd my-motion-canvas-project
npm install
npm start    # opens the Vite editor; export video from the editor`,
      },
      links: [{ label: "Open AI Browser Studio (supported alternative)", href: "/studio/browser" }],
      notes: [
        "Existing evaluation: docs/ENGINE_INTEGRATION.md §2.B and packages/video-renderer/src/engines.ts. Not installed by this task.",
      ],
    },
  ];

  return tools;
}

export interface VideoToolSummary {
  total: number;
  ready: number;
  setup: number;
  notIntegrated: number;
}

export function summarizeVideoTools(tools: VideoTool[]): VideoToolSummary {
  return {
    total: tools.length,
    ready: tools.filter((tool) => tool.state === "ready" || tool.state === "wired-not-detected")
      .length,
    setup: tools.filter((tool) => tool.state === "installed-setup").length,
    notIntegrated: tools.filter((tool) => tool.state === "not-integrated").length,
  };
}
