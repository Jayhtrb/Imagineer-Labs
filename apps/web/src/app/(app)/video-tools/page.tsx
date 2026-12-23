import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  Box,
  Boxes,
  CheckCircle2,
  CircleDashed,
  Clapperboard,
  ExternalLink,
  Film,
  Layers,
  MonitorPlay,
  PenTool,
  Play,
  ShieldAlert,
  Sparkles,
  Terminal,
  Wand2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { buttonClassName } from "@/components/ui/button";
import {
  getVideoTools,
  summarizeVideoTools,
  type VideoTool,
  type VideoToolGroup,
  type VideoToolState,
} from "@/lib/video-tools/status";

export const metadata: Metadata = { title: "Video Tools & Guides" };
export const dynamic = "force-dynamic";

const TOOL_ICONS: Record<string, LucideIcon> = {
  three: Boxes,
  gsap: Sparkles,
  pixi: Layers,
  anime: Wand2,
  ffmpeg: Film,
  playwright: MonitorPlay,
  blender: Box,
  remotion: Clapperboard,
  "motion-canvas": PenTool,
};

const STATE_STYLE: Record<VideoToolState, { pill: string; icon: LucideIcon }> = {
  ready: { pill: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700", icon: CheckCircle2 },
  "wired-not-detected": {
    pill: "border-amber-400/40 bg-amber-400/10 text-amber-800",
    icon: CircleDashed,
  },
  "installed-setup": {
    pill: "border-purple-500/25 bg-purple-500/10 text-purple-700",
    icon: Wrench,
  },
  "not-integrated": { pill: "border-border bg-white/60 text-muted", icon: CircleDashed },
};

const GROUP_META: Record<VideoToolGroup, { title: string; description: string }> = {
  browser: {
    title: "Browser animation runtimes",
    description:
      "Vendored JavaScript runtimes that are inlined into self-contained Browser Studio scenes (no CDN, no external requests). The AI agent can pick these packages, or you can write against the globals yourself. All of them render deterministically on the browser worker.",
  },
  render: {
    title: "Render & capture stack",
    description:
      "The workers and encoders behind every final video — browser scenes are captured with Playwright Chromium, and all MP4s are encoded/mixed with FFmpeg.",
  },
  external: {
    title: "Installed external tools",
    description:
      "Tools installed on this machine that plug in through an existing integration path rather than being embedded in the renderer.",
  },
  "not-integrated": {
    title: "Evaluated, not integrated",
    description:
      "Tools the repository evaluated and deliberately did not add as another render pipeline. Instructions below are for standalone use or for a deliberate future engine-seam project.",
  },
};

function StatusPill({ tool }: { tool: VideoTool }) {
  const style = STATE_STYLE[tool.state];
  const Icon = style.icon;
  return (
    <span
      className={`inline-flex flex-shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold ${style.pill}`}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {tool.stateLabel}
    </span>
  );
}

function ToolCard({ tool }: { tool: VideoTool }) {
  const Icon = TOOL_ICONS[tool.id] ?? Wrench;
  return (
    <article className="flex flex-col rounded-[24px] p-5 glass sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid h-10 w-10 flex-shrink-0 place-items-center rounded-full bg-orange-500/10 text-orange-700">
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="flex flex-wrap items-center gap-2 text-[17px] font-extrabold tracking-[-0.01em] text-foreground">
              {tool.name}
              {tool.version && (
                <span className="rounded-full border border-border bg-white/60 px-2 py-0.5 text-[10px] font-bold text-muted">
                  {tool.version}
                </span>
              )}
              {tool.wired && (
                <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                  Wired
                </span>
              )}
              {!tool.wired && tool.installed && (
                <span className="rounded-full border border-purple-500/25 bg-purple-500/10 px-2 py-0.5 text-[10px] font-bold text-purple-700">
                  Installed
                </span>
              )}
              {!tool.wired && !tool.installed && (
                <span className="rounded-full border border-border bg-white/60 px-2 py-0.5 text-[10px] font-bold text-muted">
                  Not installed
                </span>
              )}
            </h3>
            <p className="mt-0.5 text-xs font-semibold text-orange-700">{tool.tagline}</p>
          </div>
        </div>
        <StatusPill tool={tool} />
      </div>

      <p className="mt-3 text-sm leading-relaxed text-muted">{tool.description}</p>

      <div className="mt-4 grid gap-2 rounded-[16px] border border-border bg-white/45 p-3 text-xs leading-relaxed">
        <p>
          <span className="font-bold text-foreground">Installed: </span>
          <span className={tool.installed ? "text-muted" : "text-amber-800"}>
            {tool.installedDetail}
          </span>
        </p>
        <p>
          <span className="font-bold text-foreground">Wiring: </span>
          <span className="text-muted">{tool.wiring}</span>
        </p>
        <p>
          <span className="font-bold text-foreground">Licence: </span>
          <span className="text-muted">{tool.license}</span>
        </p>
        {tool.packageToken && (
          <p>
            <span className="font-bold text-foreground">Package token: </span>
            <code className="rounded bg-black/5 px-1.5 py-0.5 text-[11px] text-foreground">
              packages: [{JSON.stringify(tool.packageToken)}]
            </code>{" "}
            <span className="text-subtle">in Browser Studio / the AI agent output</span>
          </p>
        )}
        {tool.usedBy.length > 0 && (
          <p>
            <span className="font-bold text-foreground">Used by: </span>
            <span className="text-muted">{tool.usedBy.join(" · ")}</span>
          </p>
        )}
      </div>

      <div className="mt-4">
        <h4 className="mb-1.5 text-[11px] font-bold tracking-[0.14em] text-subtle uppercase">
          How to use it
        </h4>
        <ol className="flex list-decimal flex-col gap-1.5 pl-4 text-sm leading-relaxed text-foreground/90">
          {tool.steps.map((step, index) => (
            <li key={index} className="pl-1 marker:font-bold marker:text-orange-600">
              {step}
            </li>
          ))}
        </ol>
      </div>

      {tool.snippet && (
        <details className="group mt-4 rounded-[16px] border border-border bg-white/45">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-bold text-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Terminal className="h-3.5 w-3.5 text-orange-600" aria-hidden="true" />
              {tool.snippet.label}
            </span>
            <span className="text-[11px] font-semibold text-subtle group-open:hidden">Show</span>
            <span className="hidden text-[11px] font-semibold text-subtle group-open:inline">
              Hide
            </span>
          </summary>
          <pre className="overflow-x-auto border-t border-border bg-[#121426] px-3.5 py-3 text-[11px] leading-relaxed text-[#e9ecf8]">
            <code>{tool.snippet.code}</code>
          </pre>
        </details>
      )}

      {tool.notes && tool.notes.length > 0 && (
        <ul className="mt-4 flex flex-col gap-1.5 text-[11px] leading-relaxed text-subtle">
          {tool.notes.map((note, index) => (
            <li key={index} className="flex gap-1.5">
              <span
                className="mt-[7px] h-1 w-1 flex-shrink-0 rounded-full bg-orange-500/60"
                aria-hidden="true"
              />
              <span>{note}</span>
            </li>
          ))}
        </ul>
      )}

      {tool.links.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border/70 pt-3 text-xs">
          {tool.links.map((link) =>
            link.href.startsWith("/") ? (
              <Link
                key={link.href}
                href={link.href}
                className="inline-flex items-center gap-1 font-bold text-orange-700 underline-offset-2 hover:underline"
              >
                {link.label} <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            ) : (
              <a
                key={link.href}
                href={link.href}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-bold text-orange-700 underline-offset-2 hover:underline"
              >
                {link.label} <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            ),
          )}
        </div>
      )}
    </article>
  );
}

const WIZARDS: Array<{ title: string; body: string; href: string; cta: string; icon: LucideIcon }> =
  [
    {
      title: "1 · Pick how you want to create",
      body: "Reference image or idea → Cinematic Scene Studio. Free-form animated HTML/canvas → AI Browser Studio. Fast social video → Quick Reel. Full narrated production → Productions/Autopilot. Edit a timeline directly → Compositions/Video Core.",
      href: "/studio/browser",
      cta: "Open AI Browser Studio",
      icon: Clapperboard,
    },
    {
      title: "2 · Direct it",
      body: "Upload a reference image or write a scene idea (Cinematic), describe the animation to the Browser Studio AI agent, or give Autopilot a topic + channel profile. Structured specs and versioned files are preserved so you can iterate.",
      href: "/cinematic",
      cta: "Open Cinematic Studio",
      icon: Sparkles,
    },
    {
      title: "3 · Preview, then render",
      body: "Preview live in the app, tune the look/motion, then render on the existing workers. Browser-based scenes use Playwright Chromium + FFmpeg; compositions and production finals use the render worker + FFmpeg.",
      href: "/renders",
      cta: "Open Renders",
      icon: Play,
    },
    {
      title: "4 · Finish and clean up",
      body: "Send a rendered clip to production for narration, music, subtitles and the final mixed MP4. Delete old videos, studio clips and preview frames from Renders → Storage cleanup to keep workspace storage lean.",
      href: "/renders?tab=storage",
      cta: "Open Storage cleanup",
      icon: Film,
    },
  ];

const MORE_WAYS: Array<{ title: string; body: string; href: string; cta: string }> = [
  {
    title: "Cinematic Scene Studio",
    body: "Upload a reference image or describe a scene → a validated spec compiles to one of four procedural Three.js worlds with camera presets/keyframes, volumetric cloud sea, god rays and film post. Preview live, render Standard/Cinematic 16:9 or 9:16, send to production.",
    href: "/cinematic",
    cta: "Create a cinematic scene",
  },
  {
    title: "AI Browser Studio",
    body: "The AI animation engineer writes a self-contained HTML/CSS/JS scene using the vendored runtimes (Three.js, GSAP, PixiJS, Anime.js, React) and the deterministic STUDIO.onFrame contract; preview, inspect, render clips and keep immutable versions.",
    href: "/studio/browser",
    cta: "Open Browser Studio",
  },
  {
    title: "Quick 2D Cinematic templates",
    body: "Four Canvas/CSS cinematic templates for fast 2D titles and motion pieces. Fill in copy, get a preview and render on the browser worker.",
    href: "/cinematic?tab=templates",
    cta: "Open Quick 2D Templates",
  },
  {
    title: "Quick Reel",
    body: "Prompt + platform + duration → AI Director builds a ready-made social reel with narration, captions and music. Connector tools (such as a Blender MCP tool) can be called from the connector system.",
    href: "/quick-reel",
    cta: "Create a Quick Reel",
  },
  {
    title: "Productions / Autopilot",
    body: "Full narrated production from a brief and channel profile: planning, scene assets, hyperframes/browser scenes, mixed assembly, FFmpeg final render and review. This is where Cinematic clips go when you choose Send to production.",
    href: "/productions",
    cta: "Open Productions",
  },
  {
    title: "Video Core compositions",
    body: "Schema-driven 2D compositions (scenes, layers, keyframes, text, shapes, audio, subtitles) rendered through React SSR → SVG → resvg → FFmpeg. Edit in Creative Mode or Code Mode, or render from a project.",
    href: "/projects",
    cta: "Open Projects",
  },
  {
    title: "HyperFrames, Huashu Art Motion, Papercraft, Line Art",
    body: "Specialised production engines selected by the AI Director for browser/HTML scenes and stylised motion. See the Capability Catalogue for what each engine accepts and where it is wired.",
    href: "/capabilities",
    cta: "Open Capability Catalogue",
  },
  {
    title: "Renders & storage cleanup",
    body: "Every MP4 export lands on the Renders page. Delete old renders, studio clips and preview frames (admin-only), or select everything older than 30 days to free storage.",
    href: "/renders?tab=storage",
    cta: "Manage stored media",
  },
];

export default async function VideoToolsPage() {
  const tools = await getVideoTools();
  const summary = summarizeVideoTools(tools);
  const groupOrder: VideoToolGroup[] = ["browser", "render", "external", "not-integrated"];

  return (
    <>
      <PageHeader
        title="Video Tools & Guides"
        description="What's installed, what's wired into Imagineer, and exactly how to use each tool — or the built-in paths — to create videos."
        actions={
          <>
            <Link href="/studio/browser" className={buttonClassName({ size: "sm" })}>
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              AI Browser Studio
            </Link>
            <Link
              href="/cinematic"
              className={buttonClassName({ variant: "secondary", size: "sm" })}
            >
              Cinematic Studio
            </Link>
          </>
        }
      />

      <div className="flex flex-col gap-6">
        <section className="rounded-[26px] p-5 glass sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-3xl">
              <p className="text-[10px] font-bold tracking-[0.2em] text-orange-600 uppercase">
                Straight answer
              </p>
              <h2 className="mt-1.5 text-[22px] font-extrabold tracking-[-0.02em] text-foreground sm:text-[26px]">
                Six of the nine tools are installed and wired end to end. Here is the exact status.
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                <strong className="text-foreground">
                  Three.js, GSAP, PixiJS, Anime.js, FFmpeg and Playwright
                </strong>{" "}
                are installed and wired into real render paths (PixiJS and Anime.js were added to
                Browser Studio as part of this update).{" "}
                <strong className="text-foreground">Blender</strong> is installed on this machine
                and uses the existing MCP Connectors path.{" "}
                <strong className="text-foreground">Remotion</strong> and{" "}
                <strong className="text-foreground">Motion Canvas</strong> are not installed or
                wired: Remotion needs a commercial licence and a second Node pipeline; Motion Canvas
                has no Node renderer, needs a browser + Vite dev server and its exporter is GPLv3.
                The repository intentionally keeps those decisions and documents them below.
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
              <div className="rounded-[16px] border border-border bg-white/55 px-3 py-2">
                <dt className="text-[10px] font-bold tracking-[0.12em] text-subtle uppercase">
                  Tracked
                </dt>
                <dd className="mt-0.5 text-xl font-extrabold text-foreground tabular-nums">
                  {summary.total}
                </dd>
              </div>
              <div className="rounded-[16px] border border-emerald-500/25 bg-emerald-500/8 px-3 py-2">
                <dt className="text-[10px] font-bold tracking-[0.12em] text-emerald-700 uppercase">
                  Ready
                </dt>
                <dd className="mt-0.5 text-xl font-extrabold text-emerald-800 tabular-nums">
                  {summary.ready}
                </dd>
              </div>
              <div className="rounded-[16px] border border-purple-500/25 bg-purple-500/8 px-3 py-2">
                <dt className="text-[10px] font-bold tracking-[0.12em] text-purple-700 uppercase">
                  Setup
                </dt>
                <dd className="mt-0.5 text-xl font-extrabold text-purple-800 tabular-nums">
                  {summary.setup}
                </dd>
              </div>
              <div className="rounded-[16px] border border-border bg-white/55 px-3 py-2">
                <dt className="text-[10px] font-bold tracking-[0.12em] text-subtle uppercase">
                  Not wired
                </dt>
                <dd className="mt-0.5 text-xl font-extrabold text-foreground tabular-nums">
                  {summary.notIntegrated}
                </dd>
              </div>
            </dl>
          </div>
          <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-subtle">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
            <span>
              Installed status is probed live on the host serving this page. In a split deployment
              the browser/render workers need their own FFmpeg, Playwright and Chromium (see Setup
              below). “Wired” means code paths in this repository use the tool.
            </span>
          </p>
        </section>

        <section>
          <div className="mb-3 px-1">
            <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              How a video gets made here
            </h2>
            <p className="mt-1 max-w-3xl text-sm text-muted">
              Four steps. Pick the creation path that fits, direct it, render it, then finish or
              clean up.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {WIZARDS.map((step) => {
              const Icon = step.icon;
              return (
                <div key={step.title} className="flex flex-col rounded-[22px] p-4 glass">
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-orange-500/10 text-orange-700">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <h3 className="mt-2.5 text-sm font-extrabold text-foreground">{step.title}</h3>
                  <p className="mt-1 flex-1 text-xs leading-relaxed text-muted">{step.body}</p>
                  <Link
                    href={step.href}
                    className="mt-3 inline-flex items-center gap-1 text-xs font-bold text-orange-700 underline-offset-2 hover:underline"
                  >
                    {step.cta} <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>
              );
            })}
          </div>
        </section>

        {groupOrder.map((group) => {
          const groupTools = tools.filter((tool) => tool.group === group);
          if (groupTools.length === 0) return null;
          const meta = GROUP_META[group];
          return (
            <section key={group}>
              <div className="mb-3 flex flex-wrap items-end justify-between gap-2 px-1">
                <div>
                  <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
                    {meta.title}
                  </h2>
                  <p className="mt-1 max-w-4xl text-sm text-muted">{meta.description}</p>
                </div>
                <span className="rounded-full border border-border bg-white/60 px-2.5 py-1 text-[10px] font-bold text-muted">
                  {groupTools.length} tool{groupTools.length === 1 ? "" : "s"}
                </span>
              </div>
              <div className="grid gap-4 xl:grid-cols-2">
                {groupTools.map((tool) => (
                  <ToolCard key={tool.id} tool={tool} />
                ))}
              </div>
            </section>
          );
        })}

        <section>
          <div className="mb-3 px-1">
            <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              More ways to create videos in Imagineer
            </h2>
            <p className="mt-1 max-w-3xl text-sm text-muted">
              You don’t need to drive a low-level tool yourself — these are the product surfaces
              that combine the toolchain above into complete video workflows.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {MORE_WAYS.map((item) => (
              <Link
                key={item.href + item.title}
                href={item.href}
                className="group flex flex-col rounded-[22px] p-4 glass transition-shadow hover:shadow-[0_18px_36px_-24px_rgba(60,65,90,0.5)] sm:p-5"
              >
                <h3 className="text-sm font-extrabold text-foreground group-hover:text-orange-700">
                  {item.title}
                </h3>
                <p className="mt-1 flex-1 text-xs leading-relaxed text-muted">{item.body}</p>
                <span className="mt-3 inline-flex items-center gap-1 text-xs font-bold text-orange-700">
                  {item.cta}{" "}
                  <ArrowRight
                    className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5"
                    aria-hidden="true"
                  />
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section className="rounded-[24px] p-5 glass sm:p-6">
          <div className="mb-3 flex items-center gap-2">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-orange-500/10 text-orange-700">
              <Terminal className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-foreground">Setup &amp; runbook</h2>
              <p className="text-xs text-muted">
                Workers are what actually render; the web app only queues jobs and previews. Start
                only the workers you need.
              </p>
            </div>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="rounded-[16px] border border-border bg-white/45 p-3.5 text-xs leading-relaxed">
              <h3 className="font-bold text-foreground">1 · Web app</h3>
              <pre className="mt-2 overflow-x-auto rounded-[12px] bg-[#121426] px-3 py-2.5 text-[11px] text-[#e9ecf8]">
                <code>
                  pnpm install{"\n"}pnpm --filter @imagineer/web dev{"\n"}# or: pnpm --filter
                  @imagineer/web build && pnpm --filter @imagineer/web start
                </code>
              </pre>
              <p className="mt-2 text-subtle">
                Fill apps/web/.env.local with your Supabase URL/keys (see docs/SETUP.md) and set
                BROWSER_RENDER_ENABLED=true for browser clip rendering.
              </p>
            </div>
            <div className="rounded-[16px] border border-border bg-white/45 p-3.5 text-xs leading-relaxed">
              <h3 className="font-bold text-foreground">
                2 · Browser worker (Playwright + Chromium + FFmpeg)
              </h3>
              <pre className="mt-2 overflow-x-auto rounded-[12px] bg-[#121426] px-3 py-2.5 text-[11px] text-[#e9ecf8]">
                <code>
                  cp services/browser-renderer/.env.example services/browser-renderer/.env{"\n"}#
                  set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, CHROMIUM_PATH, FFMPEG_PATH,
                  FFPROBE_PATH{"\n"}pnpm --filter @imagineer/browser-renderer start
                </code>
              </pre>
              <p className="mt-2 text-subtle">
                Required for previews/clips in AI Browser Studio, Cinematic Studio, Cinematic Scene
                Studio and production browser scenes.
              </p>
            </div>
            <div className="rounded-[16px] border border-border bg-white/45 p-3.5 text-xs leading-relaxed">
              <h3 className="font-bold text-foreground">3 · Render worker (FFmpeg + resvg)</h3>
              <pre className="mt-2 overflow-x-auto rounded-[12px] bg-[#121426] px-3 py-2.5 text-[11px] text-[#e9ecf8]">
                <code>
                  cp services/render-worker/.env.example services/render-worker/.env{"\n"}# set
                  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY{"\n"}pnpm --filter
                  @imagineer/render-worker start
                </code>
              </pre>
              <p className="mt-2 text-subtle">
                Required for “Render MP4” on compositions and production finals/mixed assembly. Run
                the production worker too when using Autopilot.
              </p>
            </div>
            <div className="rounded-[16px] border border-border bg-white/45 p-3.5 text-xs leading-relaxed">
              <h3 className="font-bold text-foreground">4 · Optional: Blender via Connectors</h3>
              <p className="mt-1.5 text-muted">
                Start Blender with the BlenderMCP add-on on the worker host (port 9876), then add a
                stdio MCP server at{" "}
                <Link
                  href="/connectors"
                  className="font-bold text-orange-700 underline underline-offset-2"
                >
                  Connectors
                </Link>
                : command <code className="rounded bg-black/5 px-1">uvx</code>, args{" "}
                <code className="rounded bg-black/5 px-1">blender-mcp</code>. Discover tools, call
                one, and save outputs to the Asset Library. Trusted local use only (GPL + arbitrary
                Python).
              </p>
              <p className="mt-2 text-subtle">
                Docs: docs/CONNECTORS.md · full tool guide: docs/VIDEO_TOOLS.md · workers:
                docs/SETUP.md
              </p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border/70 pt-3 text-xs">
            <Link
              href="/renders?tab=storage"
              className="inline-flex items-center gap-1 font-bold text-orange-700 underline-offset-2 hover:underline"
            >
              <Film className="h-3.5 w-3.5" aria-hidden="true" /> Clean up old renders &amp; clips
            </Link>
            <span className="text-subtle">·</span>
            <Link
              href="/capabilities"
              className="inline-flex items-center gap-1 font-bold text-orange-700 underline-offset-2 hover:underline"
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" /> Capability Catalogue
            </Link>
            <span className="text-subtle">·</span>
            <Link
              href="/settings"
              className="inline-flex items-center gap-1 font-bold text-orange-700 underline-offset-2 hover:underline"
            >
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" /> Settings &amp; API Hub
            </Link>
            <span className="ml-auto text-[11px] text-subtle">
              Browser runtimes are vendored and rebuilt with{" "}
              <code className="rounded bg-black/5 px-1">
                node scripts/studio/build-runtimes.mjs
              </code>
              .
            </span>
          </div>
        </section>

        <p className="px-1 text-[11px] leading-relaxed text-subtle">
          Not sure which path fits? For a filmic 3D scene from an image or idea use{" "}
          <strong className="text-muted">Cinematic Studio</strong>. For custom animated motion with
          code/HTML use <strong className="text-muted">AI Browser Studio</strong>. For a narrated,
          scored final video use <strong className="text-muted">Productions</strong>. Full written
          guide and caveats: <code className="rounded bg-black/5 px-1">docs/VIDEO_TOOLS.md</code>.
        </p>
      </div>
    </>
  );
}
