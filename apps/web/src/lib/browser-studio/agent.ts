import "server-only";

import { z } from "zod";
import { completeStructured, type ChatUsage } from "@/lib/production/llm";
import type { DB } from "@/lib/video/service";
import { buildBrowserStudioHtml, type StudioPackage } from "./html";
import {
  getBrowserStudioTemplate,
  BROWSER_STUDIO_TEMPLATES,
} from "./templates";
import { STUDIO_RUNTIME_DOCS } from "./runtime-source";
import {
  createStudioVersion,
  getStudioProject,
  inspectStudioVersion,
  renderStudioVersionClip,
} from "./service";
import {
  BrowserStudioError,
  sanitizeStudioText,
  type StudioDiagnostics,
  type StudioVersionRow,
} from "./types";

const MAX_OUTPUT_TOKENS = 7_000;
const ALLOWED_PACKAGES = ["gsap", "three", "react"] as const;

const agentFilesSchema = z.object({
  html: z.string().min(1).max(250_000),
  css: z.string().max(250_000).default(""),
  js: z.string().min(1).max(400_000),
});

const generateOutputSchema = z.object({
  title: z.string().min(1).max(120),
  subtitle: z.string().max(200).optional().default(""),
  summary: z.string().max(1200).optional().default(""),
  packages: z.array(z.enum(ALLOWED_PACKAGES)).max(3).optional().default([]),
  files: agentFilesSchema,
  notes: z.array(z.string().max(500)).max(8).optional().default([]),
});

const repairOutputSchema = z.object({
  packages: z.array(z.enum(ALLOWED_PACKAGES)).max(3).optional().default([]),
  files: agentFilesSchema,
  notes: z.array(z.string().max(500)).max(8).optional().default([]),
});

type AgentCandidate = {
  title: string;
  subtitle: string;
  files: { html: string; css: string; js: string };
  packages: StudioPackage[];
  notes: string[];
  summary: string;
};

type InspectionVerdict = { pass: boolean; reasons: string[] };

export interface StudioAgentOptions {
  workspaceId: string;
  userId: string;
  mode: "generate" | "edit";
  /** Creative brief for generate, or change request for edit. */
  prompt: string;
  /** Existing project for edit. */
  projectId?: string;
  /** Kind/template hint for generation. */
  kind?: string;
  /** Scene duration for generation (seconds). */
  durationSeconds?: number;
  maxRepairs?: number;
  /** Render a validated clip after the inspection loop (Autopilot). */
  renderFinal?: boolean;
  /** Optional preload of brief/title from a caller (production capability). */
  titleHint?: string;
  subtitleHint?: string;
  /** Existing parent version to edit from (defaults to current version). */
  baseVersionId?: string | null;
}

export interface StudioAgentResult {
  projectId: string;
  versionId: string;
  version: StudioVersionRow;
  diagnostics: StudioDiagnostics;
  report: string;
  agentRunId: string;
  inspections: number;
  repairs: number;
  renderedClip: { jobId: string; storagePath: string; mediaProbe: Record<string, unknown> } | null;
  notes: string[];
}

export interface StudioAgentFailedResult {
  ok: false;
  projectId: string;
  agentRunId: string;
  report: string;
  error: string;
  diagnostics: StudioDiagnostics | null;
  inspections: number;
  repairs: number;
}

export class BrowserStudioAgentError extends BrowserStudioError {
  readonly result: StudioAgentFailedResult;
  constructor(result: StudioAgentFailedResult) {
    super(result.error, false, "agent_failed");
    this.name = "BrowserStudioAgentError";
    this.result = result;
  }
}

function escapeForPrompt(value: string): string {
  return value.replace(/```/g, "'''").slice(0, 4_000);
}

function templateReference(kind: string | undefined): string {
  if (!kind) return "";
  const template = getBrowserStudioTemplate(kind);
  if (!template) return "";
  try {
    const reference = template.build({ title: "Reference title", subtitle: "Reference subtitle" });
    return `\nREFERENCE PROJECT for the "${template.name}" style (return your OWN complete project adapted to the brief; do not include Markdown fences):\n${JSON.stringify(reference)}\n`;
  } catch {
    return "";
  }
}

const STYLE_GUIDE = `You are the Imagineer Labs Browser Studio animation engineer. You build self-contained browser animations that run unchanged in a sandboxed live-preview iframe and in a deterministic frame-by-frame renderer (Playwright screenshots at 30fps).

OUTPUT FORMAT — return JSON only:
{
  "title": "short scene title",
  "subtitle": "one supporting line",
  "summary": "one or two sentences about the visual idea",
  "packages": ["gsap" | "three" | "react"] (only include packages you actually use; [] if plain HTML/CSS/JS/SVG/Canvas),
  "files": { "html": "body markup snippet only (NO <html>/<head>/<body> wrapper, NO <script src>, NO <link>)", "css": "CSS for your scene", "js": "JavaScript using STUDIO.onFrame" },
  "notes": ["short notes / limitations"]
}

RUNTIME CONTRACT:
- The page already contains your html snippet in <body>, your css in a <style>, and your js in a <script> after the STUDIO runtime.
- The STUDIO runtime exposes: STUDIO.spec {title, subtitle, durationSeconds, width, height, fps, packages, data}; STUDIO.duration, STUDIO.fps, STUDIO.width, STUDIO.height, STUDIO.progress; STUDIO.onFrame((seconds, progress) => { ... }) which registers a callback invoked with absolute seconds and 0..1 progress. ALL motion MUST be a pure function of seconds/progress inside STUDIO.onFrame callbacks so frames are deterministic. No requestAnimationFrame, no setInterval, no Date.now, no Math.random for layout (seeded/fixed values only).
- If packages includes "gsap": window.gsap is GSAP 3.15. You may create paused timelines and register them on window.__timelines (e.g. window.__timelines = window.__timelines || {}; window.__timelines.main = gsap.timeline({paused:true}); ...); the STUDIO runtime seeks every timeline to seconds on each frame. Alternatively tween values yourself inside STUDIO.onFrame.
- If packages includes "three": window.THREE is Three.js; use a WebGLRenderer on a canvas sized spec.width x spec.height and render inside STUDIO.onFrame.
- If packages includes "react": window.React and window.ReactDOM (createRoot, flushSync) are available; use React.createElement (no JSX) and render synchronously inside STUDIO.onFrame.
- Use only inline HTML/CSS/SVG/Canvas and the allowed packages. NO external URLs (http:// or https://), NO remote images/fonts/scripts, NO imports, NO network, NO iframes, NO localStorage, NO cookies.
- The viewport is spec.width x spec.height; use percentages/vw/vh or the spec dimensions so 1920x1080 and 1280x720 both fit. Body has margin 0 and overflow hidden; provide a full-bleed scene (background, composition, focal visual, legible text).
- The screenshot that will be inspected is captured at ~35% of the duration. Make sure the key visual and headline are clearly visible then; also ensure the end state looks intentional.
- Duration can vary (a production scene may be 3–12s): base timings on STUDIO.duration/progress, not only hard-coded seconds.
- Do not use alert/prompt/confirm; do not navigate. Keep DOM ids/classes scoped; no external dependencies.

VISUAL QUALITY BAR: deliberate palette, strong hierarchy, generous safe margins (≥6% of width), readable type (headline ≥ 5vw at 1920 width; supporting text ≥ 1.6vw), smooth eased motion, no unstyled black screen, no overlapping chaotic elements. Prefer one clear visual idea over clutter.

${STUDIO_RUNTIME_DOCS}

AVAILABLE TEMPLATE STYLES: ${BROWSER_STUDIO_TEMPLATES.map((t) => `${t.id} (${t.category})`).join(", ")}.`;

function buildGeneratePrompt(input: {
  prompt: string;
  kind?: string;
  durationSeconds: number;
  titleHint?: string;
  subtitleHint?: string;
}): string {
  return [
    STYLE_GUIDE,
    "",
    "CREATE A NEW ANIMATION PROJECT FROM THIS BRIEF:",
    escapeForPrompt(input.prompt),
    input.titleHint ? `Suggested title: ${escapeForPrompt(input.titleHint)}` : "",
    input.subtitleHint ? `Suggested subtitle: ${escapeForPrompt(input.subtitleHint)}` : "",
    `Preferred style kind: ${input.kind ?? "designer's choice from the available styles"}.`,
    `Target duration: ${input.durationSeconds}s at 30 fps, 1920x1080.`,
    templateReference(input.kind),
    "Return the complete JSON object only. The files must be complete and immediately runnable (not pseudo-code, not placeholders).",
  ]
    .filter(Boolean)
    .join("\n");
}

function buildRepairPrompt(input: {
  originalPrompt: string;
  kind?: string;
  durationSeconds: number;
  files: { html: string; css: string; js: string };
  packages: StudioPackage[];
  diagnostics: StudioDiagnostics | null;
  validationError: string | null;
  reasons: string[];
  notes: string[];
}): string {
  return [
    STYLE_GUIDE,
    "",
    "REPAIR THE EXISTING PROJECT. Keep its creative intent but fix every defect below.",
    "ORIGINAL BRIEF (or change request):",
    escapeForPrompt(input.originalPrompt),
    input.kind ? `Style kind: ${input.kind}` : "",
    `Target duration: ${input.durationSeconds}s at 30 fps, 1920x1080.`,
    "",
    "DEFECTS DETECTED:",
    input.validationError ? `- Code validation error: ${input.validationError}` : "",
    ...input.reasons.map((reason) => `- ${reason}`),
    "",
    input.diagnostics
      ? `INSPECTION DIAGNOSTICS (from the isolated browser renderer at ~35% of the duration):\n${JSON.stringify({
          ok: input.diagnostics.ok,
          nonBlank: input.diagnostics.nonBlank,
          meanLuma: input.diagnostics.meanLuma,
          lumaStdDev: input.diagnostics.lumaStdDev,
          pageErrors: input.diagnostics.pageErrors,
          runtimeError: input.diagnostics.runtimeError,
          domText: typeof input.diagnostics.domText === "string" ? input.diagnostics.domText.slice(0, 1200) : "",
          elementCount: input.diagnostics.elementCount,
          canvasCount: input.diagnostics.canvasCount,
        })}`
      : "",
    "",
    `CURRENT FILES (packages: ${JSON.stringify(input.packages)}):`,
    JSON.stringify(input.files),
    input.notes.length ? `\nNOTES FROM THE PREVIOUS ATTEMPT: ${JSON.stringify(input.notes)}` : "",
    "",
    "Return the complete corrected JSON object: {\"packages\": [...], \"files\": {\"html\", \"css\", \"js\"}, \"notes\": [...]}. Do not return a patch or partial files.",
  ]
    .filter(Boolean)
    .join("\n");
}

function buildEditPrompt(input: {
  request: string;
  kind: string;
  durationSeconds: number;
  files: { html: string; css: string; js: string };
  packages: StudioPackage[];
  title: string;
  subtitle: string;
  previousNotes: string[];
}): string {
  return [
    STYLE_GUIDE,
    "",
    "MODIFY THE EXISTING BROWSER STUDIO PROJECT according to this change request:",
    escapeForPrompt(input.request),
    `Project title: ${escapeForPrompt(input.title)}`,
    `Project subtitle: ${escapeForPrompt(input.subtitle)}`,
    `Style kind: ${input.kind}. Target duration: ${input.durationSeconds}s, 1920x1080, 30fps.`,
    `Packages currently used: ${JSON.stringify(input.packages)}.`,
    "",
    "CURRENT FILES:",
    JSON.stringify(input.files),
    input.previousNotes.length ? `\nPREVIOUS REPAIR/DESIGN NOTES: ${JSON.stringify(input.previousNotes)}` : "",
    "",
    "Return the complete updated JSON object with \"summary\", \"packages\", \"files\": {\"html\", \"css\", \"js\"}, and \"notes\". Change only what the request needs, but keep the project runnable and visually complete. You may keep or update the packages list; only gsap/three/react are allowed.",
  ]
    .filter(Boolean)
    .join("\n");
}

function describeDiagnostics(diagnostics: StudioDiagnostics): InspectionVerdict {
  const reasons: string[] = [];
  if (diagnostics.ok !== true) reasons.push("The browser preview did not pass the visual/runtime check.");
  if (diagnostics.nonBlank !== true) {
    reasons.push(
      `The captured frame is blank or nearly blank (mean luma ${Number(diagnostics.meanLuma ?? 0).toFixed(1)}, stddev ${Number(diagnostics.lumaStdDev ?? 0).toFixed(1)}). Draw a visible full-bleed background and foreground content.`,
    );
  }
  const pageErrors = Array.isArray(diagnostics.pageErrors) ? diagnostics.pageErrors.filter(Boolean) : [];
  if (pageErrors.length > 0) reasons.push(`Runtime/page errors: ${pageErrors.slice(0, 4).join(" | ")}`);
  if (diagnostics.runtimeError) reasons.push(`Scene runtime error: ${String(diagnostics.runtimeError).slice(0, 600)}`);
  const domText = String(diagnostics.domText ?? "").trim();
  const canvasCount = Number(diagnostics.canvasCount ?? 0);
  if (domText.length < 8 && canvasCount === 0) {
    reasons.push("No visible DOM text and no canvas were found; add readable on-screen text and a visual composition.");
  }
  if (diagnostics.analysisError) reasons.push(`Screenshot analysis failed: ${diagnostics.analysisError}`);
  return { pass: reasons.length === 0, reasons };
}

function candidatePackages(
  requested: readonly StudioPackage[],
  fallback: readonly StudioPackage[],
): StudioPackage[] {
  const source = requested.length > 0 ? requested : fallback;
  return [...new Set(source.filter((p): p is StudioPackage => (ALLOWED_PACKAGES as readonly string[]).includes(p)))];
}

function reportText(input: {
  action: string;
  title: string;
  inspections: number;
  repairs: number;
  diagnostics: StudioDiagnostics;
  notes: string[];
  rendered: { storagePath: string; mediaProbe: Record<string, unknown> } | null;
}): string {
  const lines = [
    `${input.action}: ${input.title}`,
    `Inspections: ${input.inspections}; repairs: ${input.repairs}.`,
    `Final visual/runtime inspection: ${input.diagnostics.ok === true ? "passed" : "failed"} (non-blank: ${input.diagnostics.nonBlank === true ? "yes" : "no"}; mean luma ${Number(input.diagnostics.meanLuma ?? 0).toFixed(1)}, stddev ${Number(input.diagnostics.lumaStdDev ?? 0).toFixed(1)}; page errors ${Array.isArray(input.diagnostics.pageErrors) ? input.diagnostics.pageErrors.length : 0}; runtime error ${input.diagnostics.runtimeError ? "yes" : "no"}).`,
  ];
  if (input.rendered) {
    lines.push(
      `Rendered clip: ${input.rendered.storagePath} (${Number(input.rendered.mediaProbe.width ?? 0)}x${Number(input.rendered.mediaProbe.height ?? 0)}, ${Number(input.rendered.mediaProbe.durationSeconds ?? 0).toFixed(3)}s, ${Number(input.rendered.mediaProbe.fps ?? 0)}fps, ${Number(input.rendered.mediaProbe.bytes ?? 0)} bytes).`,
    );
  } else {
    lines.push("No clip was rendered in this agent run; the validated project version is ready to render or hand off.");
  }
  if (input.notes.length > 0) lines.push(`Agent notes: ${input.notes.join("; ")}`);
  lines.push("Limitations: the agent only writes project files through the controlled Studio builder (no shell/filesystem/network tools); browser WebGL/Three.js and React depend on the isolated Chromium build and allowlisted packages; inspection covers a deterministic screenshot at ~35% of the duration plus DOM/runtime diagnostics, not every frame or a human aesthetic review.");
  return lines.join("\n");
}

function accumulateUsage(total: ChatUsage[], usage: ChatUsage): void {
  total.push(usage);
}

function summarizeUsage(total: ChatUsage[]): { usage: unknown[]; costUsd: number | null; provider: string | null; model: string | null } {
  const records = total.flatMap((entry) => entry.usage);
  const costs = total.map((entry) => entry.costUsd);
  const costUsd = costs.some((c) => c === null) ? null : costs.reduce<number>((sum, c) => sum + (c ?? 0), 0);
  const last = total[total.length - 1];
  return {
    usage: records as unknown[],
    costUsd,
    provider: last?.provider ?? null,
    model: last?.model ?? null,
  };
}

async function insertAgentRun(
  db: DB,
  input: { workspaceId: string; userId: string; projectId: string; versionId: string | null; mode: string; prompt: string },
): Promise<string> {
  const { data, error } = await db
    .from("browser_studio_agent_runs")
    .insert({
      project_id: input.projectId,
      workspace_id: input.workspaceId,
      version_id: input.versionId,
      mode: input.mode,
      status: "running",
      prompt: sanitizeStudioText(input.prompt).slice(0, 4000),
      created_by: input.userId,
    })
    .select("id")
    .single();
  if (error || !data) throw new BrowserStudioError(`Could not create the agent run: ${error?.message ?? "unknown error"}`);
  return String(data.id);
}

async function finishAgentRun(
  db: DB,
  input: {
    workspaceId: string;
    agentRunId: string;
    status: "succeeded" | "failed";
    report?: string;
    error?: string | null;
    versionId?: string | null;
    attempts?: number;
    usage?: { usage: unknown[]; costUsd: number | null; provider: string | null; model: string | null };
  },
): Promise<void> {
  const { error } = await db
    .from("browser_studio_agent_runs")
    .update({
      status: input.status,
      ...(input.report !== undefined ? { report: sanitizeStudioText(input.report).slice(0, 8000) } : {}),
      ...(input.error !== undefined ? { error: input.error ? sanitizeStudioText(input.error).slice(0, 2000) : null } : {}),
      ...(input.versionId !== undefined ? { version_id: input.versionId } : {}),
      ...(input.attempts !== undefined ? { attempts: Math.min(20, Math.max(0, input.attempts)) } : {}),
      ...(input.usage
        ? {
            usage: input.usage.usage as unknown as import("@/lib/supabase/database.types").Json,
            cost_usd: input.usage.costUsd,
            provider: input.usage.provider,
            model: input.usage.model,
          }
        : {}),
      finished_at: new Date().toISOString(),
    })
    .eq("id", input.agentRunId)
    .eq("workspace_id", input.workspaceId);
  if (error) console.error("[BrowserStudio] could not persist agent run result:", error.message);
}

/**
 * Runs the AI Browser Agent loop: generate/modify project code, save a version,
 * inspect it in the isolated browser worker, repair defects, and optionally
 * render the validated clip. The agent has no shell/filesystem/network tools:
 * its only output is a validated set of HTML/CSS/JS files stored as a version.
 */
export async function runBrowserStudioAgent(
  db: DB,
  options: StudioAgentOptions,
): Promise<StudioAgentResult> {
  if (!options.userId) throw new BrowserStudioError("A signed-in user is required to run the Browser Studio agent.", false, "no_user");
  const maxRepairs = Math.max(0, Math.min(3, options.maxRepairs ?? 2));
  const usageLog: ChatUsage[] = [];
  let inspections = 0;
  let repairs = 0;
  let agentRunId: string | null = null;
  let projectId: string | null = options.projectId ?? null;
  let lastDiagnostics: StudioDiagnostics | null = null;
  let lastVersionId: string | null = null;
  let lastReasons: string[] = [];
  let lastNotes: string[] = [];

  try {
    if (options.mode === "edit") {
      if (!projectId) throw new BrowserStudioError("Editing needs an existing Browser Studio project.", false, "missing_project");
      const bundle = await getStudioProject(db, options.workspaceId, projectId);
      if (!bundle) throw new BrowserStudioError("Browser Studio project not found.", false, "project_not_found");
      const base =
        (options.baseVersionId ? bundle.versions.find((v) => v.id === options.baseVersionId) : bundle.currentVersion) ?? null;
      if (!base) throw new BrowserStudioError("The project has no version to edit.", false, "no_version");
      agentRunId = await insertAgentRun(db, {
        workspaceId: options.workspaceId,
        userId: options.userId,
        projectId,
        versionId: base.id,
        mode: "edit",
        prompt: options.prompt,
      });
      let candidate: AgentCandidate = {
        title: base.title || bundle.project.name,
        subtitle: base.subtitle ?? "",
        files: base.files,
        packages: candidatePackages(base.packages as StudioPackage[], []),
        notes: [],
        summary: base.label ?? "",
      };
      let validationError: string | null = null;
      let lastParent = base.id;

      for (let attempt = 0; attempt <= maxRepairs; attempt++) {
        // 1. Ask the model for the edit/repair candidate.
        let prompt: string;
        if (attempt === 0) {
          prompt = buildEditPrompt({
            request: options.prompt,
            kind: bundle.project.kind,
            durationSeconds: Number(base.duration_seconds),
            files: base.files,
            packages: candidatePackages(base.packages as StudioPackage[], []),
            title: base.title || bundle.project.name,
            subtitle: base.subtitle ?? "",
            previousNotes: base.label ? [base.label] : [],
          });
        } else {
          prompt = buildRepairPrompt({
            originalPrompt: options.prompt,
            kind: bundle.project.kind,
            durationSeconds: Number(base.duration_seconds),
            files: candidate.files,
            packages: candidate.packages,
            diagnostics: lastDiagnostics,
            validationError,
            reasons: lastReasons,
            notes: candidate.notes,
          });
        }
        const result = await completeStructured(db, options.workspaceId, {
          task: "browser_studio.edit",
          system: STYLE_GUIDE,
          prompt,
          schema: attempt === 0 ? generateOutputSchema : repairOutputSchema,
          temperature: 0.35,
          maxTokens: MAX_OUTPUT_TOKENS,
        });
        accumulateUsage(usageLog, result.usage);
        const value = result.value as unknown as Record<string, unknown>;
        const filesValue = value.files as { html: string; css: string; js: string };
        const requestedPackages = candidatePackages(
          Array.isArray(value.packages) ? (value.packages as StudioPackage[]) : [],
          candidate.packages,
        );
        candidate = {
          ...candidate,
          files: { html: filesValue.html, css: filesValue.css, js: filesValue.js },
          packages: requestedPackages,
          notes: Array.isArray(value.notes) ? (value.notes as string[]) : [],
          title: typeof value.title === "string" && value.title.trim() ? value.title.trim().slice(0, 120) : candidate.title,
          subtitle: typeof value.subtitle === "string" ? value.subtitle.slice(0, 200) : candidate.subtitle,
        };
        validationError = null;
        try {
          buildBrowserStudioHtml({
            files: candidate.files,
            spec: {
              title: candidate.title,
              subtitle: candidate.subtitle,
              durationSeconds: Number(base.duration_seconds),
              width: Number(base.width),
              height: Number(base.height),
              fps: Number(base.fps),
              packages: candidate.packages,
              preview: false,
              data: base.data,
            },
          });
        } catch (error) {
          validationError = error instanceof Error ? error.message : String(error);
          lastReasons = [`The project files were rejected by the Studio builder: ${validationError}`];
          lastDiagnostics = null;
          if (attempt === maxRepairs) break;
          repairs += 1;
          continue;
        }
        // 2. Save an immutable version.
        const version = await createStudioVersion(db, {
          workspaceId: options.workspaceId,
          userId: options.userId,
          projectId,
          parentVersionId: attempt === 0 ? base.id : lastParent,
          files: candidate.files,
          label: attempt === 0 ? `AI edit: ${options.prompt.slice(0, 60)}` : `AI repair ${attempt}`,
          source: attempt === 0 ? "ai" : "ai_repair",
          title: candidate.title || base.title || bundle.project.name,
          subtitle: candidate.subtitle,
          packages: candidate.packages,
          data: base.data,
          durationSeconds: Number(base.duration_seconds),
          width: Number(base.width),
          height: Number(base.height),
          fps: Number(base.fps),
          queuePreview: false,
        });
        lastParent = version.id;
        lastVersionId = version.id;
        // 3. Inspect in the isolated browser worker.
        inspections += 1;
        const inspected = await inspectStudioVersion(db, {
          workspaceId: options.workspaceId,
          versionId: version.id,
          force: true,
        });
        lastDiagnostics = inspected.diagnostics;
        const verdict = describeDiagnostics(inspected.diagnostics);
        lastReasons = verdict.reasons;
        lastNotes = candidate.notes;
        if (verdict.pass) {
          await db
            .from("browser_studio_projects")
            .update({
              control_mode: "ai",
              status: "ready",
              current_version_id: version.id,
              name: sanitizeStudioText(candidate.title || bundle.project.name).slice(0, 120),
              description: sanitizeStudioText(candidate.summary || bundle.project.description || "").slice(0, 1000),
            })
            .eq("id", projectId)
            .eq("workspace_id", options.workspaceId);
          let rendered: { jobId: string; storagePath: string; mediaProbe: Record<string, unknown> } | null = null;
          if (options.renderFinal) {
            const clip = await renderStudioVersionClip(db, {
              workspaceId: options.workspaceId,
              versionId: version.id,
              force: true,
            });
            rendered = { jobId: clip.jobId, storagePath: clip.storagePath, mediaProbe: clip.mediaProbe };
          }
          const finalVersion = (await getStudioProject(db, options.workspaceId, projectId))?.currentVersion ?? version;
          const report = reportText({
            action: "Edited the Browser Studio scene",
            title: candidate.title || bundle.project.name,
            inspections,
            repairs,
            diagnostics: inspected.diagnostics,
            notes: candidate.notes,
            rendered,
          });
          const summary = summarizeUsage(usageLog);
          await finishAgentRun(db, {
            workspaceId: options.workspaceId,
            agentRunId: agentRunId!,
            status: "succeeded",
            report,
            versionId: finalVersion.id,
            attempts: inspections,
            usage: summary,
          });
          return {
            projectId,
            versionId: finalVersion.id,
            version: finalVersion,
            diagnostics: inspected.diagnostics,
            report,
            agentRunId: agentRunId!,
            inspections,
            repairs,
            renderedClip: rendered,
            notes: candidate.notes,
          };
        }
        if (attempt < maxRepairs) repairs += 1;
      }
      const failure = await failAgent(db, {
        workspaceId: options.workspaceId,
        agentRunId: agentRunId!,
        projectId,
        prompt: options.prompt,
        versionId: lastVersionId,
        diagnostics: lastDiagnostics,
        reasons: lastReasons,
        notes: lastNotes,
        usage: summarizeUsage(usageLog),
        inspections,
        repairs,
        action: "AI edit failed inspection",
      });
      throw new BrowserStudioAgentError(failure);
    }

    // ── Generate a new project from a brief ───────────────────────────────
    const template = options.kind ? getBrowserStudioTemplate(options.kind) : undefined;
    const durationSeconds = Math.max(1, Math.min(60, options.durationSeconds ?? template?.defaultDurationSeconds ?? 6));
    const width = (template as unknown as { width?: number } | undefined)?.width ?? 1920;
    const height = (template as unknown as { height?: number } | undefined)?.height ?? 1080;
    const fps = (template as unknown as { fps?: number } | undefined)?.fps ?? 30;
    const projectName = sanitizeStudioText(options.titleHint?.trim() || options.prompt.trim().split(/[.!?\n]/)[0] || template?.defaultTitle || "AI Browser Studio scene").slice(0, 120);
    const { data: projectRow, error: projectError } = await db
      .from("browser_studio_projects")
      .insert({
        workspace_id: options.workspaceId,
        name: projectName,
        description: sanitizeStudioText(options.prompt).slice(0, 1000),
        brief: sanitizeStudioText(options.prompt).slice(0, 2000),
        kind: template?.category ?? options.kind ?? "custom",
        template_id: template?.id ?? null,
        control_mode: "ai",
        status: "draft",
        metadata: { createdFrom: "ai-autopilot", requestedKind: options.kind ?? null } as unknown as import("@/lib/supabase/database.types").Json,
        created_by: options.userId,
      })
      .select("id")
      .single();
    if (projectError || !projectRow) {
      throw new BrowserStudioError(`Could not create the Browser Studio project: ${projectError?.message ?? "unknown error"}`);
    }
    projectId = String(projectRow.id);
    agentRunId = await insertAgentRun(db, {
      workspaceId: options.workspaceId,
      userId: options.userId,
      projectId,
      versionId: null,
      mode: "generate",
      prompt: options.prompt,
    });
    const templatePackages = candidatePackages((template?.packages ?? []) as StudioPackage[], []);
    let candidate: AgentCandidate = {
      title: options.titleHint?.trim() || projectName,
      subtitle: options.subtitleHint?.trim() || template?.defaultSubtitle || "",
      files: { html: "", css: "", js: "" },
      packages: templatePackages,
      notes: [],
      summary: "",
    };
    let validationError: string | null = null;
    let lastParent: string | null = null;
    let usageError: unknown = null;

    for (let attempt = 0; attempt <= maxRepairs; attempt++) {
      const prompt =
        attempt === 0
          ? buildGeneratePrompt({
              prompt: options.prompt,
              kind: options.kind,
              durationSeconds,
              titleHint: options.titleHint,
              subtitleHint: options.subtitleHint,
            })
          : buildRepairPrompt({
              originalPrompt: options.prompt,
              kind: options.kind,
              durationSeconds,
              files: candidate.files,
              packages: candidate.packages,
              diagnostics: lastDiagnostics,
              validationError,
              reasons: lastReasons,
              notes: candidate.notes,
            });
      let value: Record<string, unknown>;
      try {
        const result = await completeStructured(db, options.workspaceId, {
          task: "browser_studio.generate",
          system: STYLE_GUIDE,
          prompt,
          schema: attempt === 0 ? generateOutputSchema : repairOutputSchema,
          temperature: 0.4,
          maxTokens: MAX_OUTPUT_TOKENS,
        });
        accumulateUsage(usageLog, result.usage);
        value = result.value as unknown as Record<string, unknown>;
      } catch (error) {
        usageError = error;
        lastReasons = [error instanceof Error ? error.message : String(error)];
        lastDiagnostics = null;
        validationError = null;
        if (attempt === maxRepairs) break;
        repairs += 1;
        continue;
      }
      const filesValue = value.files as { html: string; css: string; js: string };
      candidate = {
        title: typeof value.title === "string" && value.title.trim() ? value.title.trim().slice(0, 120) : candidate.title,
        subtitle: typeof value.subtitle === "string" ? value.subtitle.slice(0, 200) : candidate.subtitle,
        summary: typeof value.summary === "string" ? value.summary.slice(0, 1200) : candidate.summary,
        files: { html: filesValue.html, css: filesValue.css, js: filesValue.js },
        packages: candidatePackages(
          Array.isArray(value.packages) ? (value.packages as StudioPackage[]) : [],
          templatePackages,
        ),
        notes: Array.isArray(value.notes) ? (value.notes as string[]) : [],
      };
      validationError = null;
      try {
        buildBrowserStudioHtml({
          files: candidate.files,
          spec: {
            title: candidate.title,
            subtitle: candidate.subtitle,
            durationSeconds,
            width,
            height,
            fps,
            packages: candidate.packages,
            preview: false,
            data: {},
          },
        });
      } catch (error) {
        validationError = error instanceof Error ? error.message : String(error);
        lastReasons = [`The project files were rejected by the Studio builder: ${validationError}`];
        lastDiagnostics = null;
        if (attempt === maxRepairs) break;
        repairs += 1;
        continue;
      }
      const version = await createStudioVersion(db, {
        workspaceId: options.workspaceId,
        userId: options.userId,
        projectId,
        parentVersionId: lastParent,
        files: candidate.files,
        label: attempt === 0 ? "AI draft" : `AI repair ${attempt}`,
        source: attempt === 0 ? "ai" : "ai_repair",
        title: candidate.title,
        subtitle: candidate.subtitle,
        packages: candidate.packages,
        data: {},
        durationSeconds,
        width,
        height,
        fps,
        queuePreview: false,
      });
      lastParent = version.id;
      lastVersionId = version.id;
      inspections += 1;
      const inspected = await inspectStudioVersion(db, {
        workspaceId: options.workspaceId,
        versionId: version.id,
        force: true,
      });
      lastDiagnostics = inspected.diagnostics;
      const verdict = describeDiagnostics(inspected.diagnostics);
      lastReasons = verdict.reasons;
      lastNotes = candidate.notes;
      if (verdict.pass) {
        await db
          .from("browser_studio_projects")
          .update({
            control_mode: "ai",
            status: "ready",
            current_version_id: version.id,
            name: sanitizeStudioText(candidate.title).slice(0, 120),
            description: sanitizeStudioText(candidate.summary || options.prompt).slice(0, 1000),
            brief: sanitizeStudioText(options.prompt).slice(0, 2000),
            kind: template?.category ?? options.kind ?? "custom",
            template_id: template?.id ?? null,
            metadata: { createdFrom: "ai-autopilot", requestedKind: options.kind ?? null } as unknown as import("@/lib/supabase/database.types").Json,
          })
          .eq("id", projectId)
          .eq("workspace_id", options.workspaceId);
        let rendered: { jobId: string; storagePath: string; mediaProbe: Record<string, unknown> } | null = null;
        if (options.renderFinal) {
          const clip = await renderStudioVersionClip(db, {
            workspaceId: options.workspaceId,
            versionId: version.id,
            force: true,
          });
          rendered = { jobId: clip.jobId, storagePath: clip.storagePath, mediaProbe: clip.mediaProbe };
        }
        const finalVersion = (await getStudioProject(db, options.workspaceId, projectId))?.currentVersion ?? version;
        const report = reportText({
          action: "Generated a Browser Studio project",
          title: candidate.title,
          inspections,
          repairs,
          diagnostics: inspected.diagnostics,
          notes: candidate.notes,
          rendered,
        });
        await finishAgentRun(db, {
          workspaceId: options.workspaceId,
          agentRunId: agentRunId!,
          status: "succeeded",
          report,
          versionId: finalVersion.id,
          attempts: inspections,
          usage: summarizeUsage(usageLog),
        });
        return {
          projectId,
          versionId: finalVersion.id,
          version: finalVersion,
          diagnostics: inspected.diagnostics,
          report,
          agentRunId: agentRunId!,
          inspections,
          repairs,
          renderedClip: rendered,
          notes: candidate.notes,
        };
      }
      if (attempt < maxRepairs) repairs += 1;
    }
    const failure = await failAgent(db, {
      workspaceId: options.workspaceId,
      agentRunId: agentRunId!,
      projectId,
      prompt: options.prompt,
      versionId: lastVersionId,
      diagnostics: lastDiagnostics,
      reasons: lastReasons,
      notes: lastNotes,
      usage: summarizeUsage(usageLog),
      inspections,
      repairs,
      action: "AI generation failed inspection",
      extraError: usageError instanceof Error ? usageError.message : null,
    });
    throw new BrowserStudioAgentError(failure);
  } catch (error) {
    if (error instanceof BrowserStudioAgentError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (agentRunId && projectId) {
      await finishAgentRun(db, {
        workspaceId: options.workspaceId,
        agentRunId,
        status: "failed",
        error: message,
        versionId: lastVersionId,
        attempts: inspections,
        usage: summarizeUsage(usageLog),
      }).catch(() => {});
    }
    throw error;
  }
}

async function failAgent(
  db: DB,
  input: {
    workspaceId: string;
    agentRunId: string;
    projectId: string;
    prompt: string;
    versionId: string | null;
    diagnostics: StudioDiagnostics | null;
    reasons: string[];
    notes: string[];
    usage: { usage: unknown[]; costUsd: number | null; provider: string | null; model: string | null };
    inspections: number;
    repairs: number;
    action: string;
    extraError?: string | null;
  },
): Promise<StudioAgentFailedResult> {
  const report = [
    `${input.action} after ${input.inspections} inspection(s) and ${input.repairs} repair(s).`,
    input.reasons.length ? `Remaining defects: ${input.reasons.join(" | ")}` : "No diagnostics were returned.",
    input.diagnostics
      ? `Last inspection: non-blank=${String(input.diagnostics.nonBlank)}; luma=${String(input.diagnostics.meanLuma)}; errors=${JSON.stringify(input.diagnostics.pageErrors ?? [])}; runtime=${String(input.diagnostics.runtimeError ?? "none")}.`
      : "",
    input.notes.length ? `Agent notes: ${input.notes.join("; ")}` : "",
    "The latest version is retained in the project (marked draft) so the scene can be repaired manually or with another AI request.",
  ]
    .filter(Boolean)
    .join("\n");
  const error = input.extraError || input.reasons[0] || "The Browser Studio agent could not produce a valid animation.";
  await finishAgentRun(db, {
    workspaceId: input.workspaceId,
    agentRunId: input.agentRunId,
    status: "failed",
    report,
    error,
    versionId: input.versionId,
    attempts: input.inspections,
    usage: input.usage,
  });
  try {
    if (input.versionId) {
      await db
        .from("browser_studio_projects")
        .update({ status: "draft" })
        .eq("id", input.projectId)
        .eq("workspace_id", input.workspaceId);
    }
  } catch {
    // best effort; the failure report is already recorded
  }
  return {
    ok: false,
    projectId: input.projectId,
    agentRunId: input.agentRunId,
    report,
    error,
    diagnostics: input.diagnostics,
    inspections: input.inspections,
    repairs: input.repairs,
  };
}
