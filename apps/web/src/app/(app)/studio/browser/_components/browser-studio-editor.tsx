"use client";

import Link from "next/link";
import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Bot,
  Camera,
  CheckCircle2,
  CircleAlert,
  Code2,
  Film,
  Hand,
  History,
  Play,
  Save,
  Sparkles,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import {
  aiEditProjectAction,
  handoffStudioProjectAction,
  inspectVersionAction,
  renderVersionClipAction,
  saveManualVersionAction,
  setStudioModeAction,
  type StudioActionState,
} from "../actions";

interface VersionSummary {
  id: string;
  versionNumber: number;
  label: string;
  source: string;
  createdAt: string;
  previewStatus: string;
  clipStatus: string;
  parentVersionId: string | null;
}

interface SelectedVersion {
  id: string;
  versionNumber: number;
  title: string;
  subtitle: string;
  files: { html: string; css: string; js: string };
  packages: string[];
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
  diagnostics: Record<string, unknown> | null;
  previewStatus: string;
  clipStatus: string;
  clipMediaProbe: Record<string, unknown> | null;
  source: string;
}

interface AgentRun {
  id: string;
  mode: string;
  status: string;
  attempts: number;
  report: string;
  error: string | null;
  versionId: string | null;
  createdAt: string;
}

interface Props {
  project: {
    id: string;
    name: string;
    description: string;
    kind: string;
    controlMode: "ai" | "manual";
    status: string;
    brief: string;
  };
  versions: VersionSummary[];
  selected: SelectedVersion;
  previewHtml: string;
  previewError: string | null;
  previewImageUrl: string | null;
  clipUrl: string | null;
  agentRuns: AgentRun[];
}

const FIELD =
  "neo-field w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground placeholder:text-subtle focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none";
const CODE_AREA =
  "neo-field w-full rounded-[14px] p-3.5 font-mono text-[12px] leading-relaxed text-foreground focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none";

function diagnosticsSummary(d: Record<string, unknown> | null) {
  if (!d) return null;
  const errors = Array.isArray(d.pageErrors) ? (d.pageErrors as unknown[]).filter(Boolean) : [];
  const frames = Array.isArray(d.frames)
    ? (d.frames as Array<Record<string, unknown>>).map((frame) => ({
        frame: Number(frame.frame ?? 0),
        ratio: Number(frame.ratio ?? 0),
        nonBlank: frame.nonBlank === true,
        meanLuma: Number(frame.meanLuma ?? 0),
        lumaStdDev: Number(frame.lumaStdDev ?? 0),
        diff:
          frame.diffFromPrevious === null || frame.diffFromPrevious === undefined
            ? null
            : Number(frame.diffFromPrevious),
        ok: frame.ok === true,
        pageErrors: Array.isArray(frame.pageErrors) ? frame.pageErrors.length : 0,
      }))
    : [];
  const motion = (d.motion && typeof d.motion === "object" ? d.motion : null) as Record<
    string,
    unknown
  > | null;
  const text = (d.text && typeof d.text === "object" ? d.text : null) as Record<
    string,
    unknown
  > | null;
  const defects = Array.isArray(d.defects)
    ? (d.defects as Array<Record<string, unknown>>).map((defect) => ({
        code: String(defect.code ?? ""),
        severity: defect.severity === "warning" ? "warning" : "error",
        message: String(defect.message ?? ""),
        frame: defect.frame === undefined ? null : Number(defect.frame),
        ratio: defect.ratio === undefined ? null : Number(defect.ratio),
      }))
    : [];
  const multiFrame = frames.length > 0 || d.kind === "studio_inspect";
  const meanLuma = frames.length
    ? frames.reduce((sum, frame) => sum + frame.meanLuma, 0) / frames.length
    : Number(d.meanLuma ?? 0);
  const lumaStdDev = frames.length
    ? frames.reduce((sum, frame) => sum + frame.lumaStdDev, 0) / frames.length
    : Number(d.lumaStdDev ?? 0);
  return {
    multiFrame,
    ok: d.ok === true,
    nonBlank: frames.length ? frames.every((frame) => frame.nonBlank) : d.nonBlank === true,
    meanLuma,
    lumaStdDev,
    frames,
    motionProgressed: motion ? motion.progressed === true : null,
    motionMaxDiff: motion ? Number(motion.maxDiff ?? 0) : null,
    textOverflow: text ? Number(text.overflowCount ?? 0) : 0,
    textOffscreen: text ? Number(text.offscreenCount ?? 0) : 0,
    tinyText: text ? Number(text.tinyCount ?? 0) : 0,
    defects,
    errors,
    runtimeError: d.runtimeError ? String(d.runtimeError) : null,
    domText:
      typeof d.domText === "string"
        ? d.domText
        : frames.length
          ? String((d.frames as Array<Record<string, unknown>>)[0]?.domText ?? "")
          : "",
    elementCount: Number(d.elementCount ?? 0),
    canvasCount: Number(d.canvasCount ?? 0),
    previewFrame: Number(d.previewFrame ?? 0),
    summary: typeof d.summary === "string" ? d.summary : "",
  };
}

export function BrowserStudioEditor({
  project,
  versions,
  selected,
  previewHtml,
  previewError,
  previewImageUrl,
  clipUrl,
  agentRuns,
}: Props) {
  const router = useRouter();
  const mode = project.controlMode;
  const [tab, setTab] = useState<"html" | "css" | "js">("html");
  const [title, setTitle] = useState(selected.title || project.name);
  const [subtitle, setSubtitle] = useState(selected.subtitle);
  const [packages, setPackages] = useState<string[]>(selected.packages);
  const [html, setHtml] = useState(selected.files.html);
  const [css, setCss] = useState(selected.files.css);
  const [js, setJs] = useState(selected.files.js);
  const [aiPrompt, setAiPrompt] = useState("");
  const previewWrapRef = useRef<HTMLDivElement>(null);
  const [previewScale, setPreviewScale] = useState(0.33);
  const diagnosis = useMemo(() => diagnosticsSummary(selected.diagnostics), [selected.diagnostics]);

  useEffect(() => {
    const el = previewWrapRef.current;
    if (!el) return;
    const update = () => {
      const width = el.clientWidth;
      if (width > 0) setPreviewScale(width / Math.max(1, selected.width));
    };
    update();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(update);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [selected.width]);

  const [modeState, modeAction, modePending] = useActionState<StudioActionState, FormData>(
    setStudioModeAction,
    {},
  );
  const [saveState, saveAction, savePending] = useActionState<StudioActionState, FormData>(
    saveManualVersionAction,
    {},
  );
  const [aiState, aiAction, aiPending] = useActionState<StudioActionState, FormData>(
    aiEditProjectAction,
    {},
  );
  const [inspectState, inspectAction, inspectPending] = useActionState<StudioActionState, FormData>(
    inspectVersionAction,
    {},
  );
  const [renderState, renderAction, renderPending] = useActionState<StudioActionState, FormData>(
    renderVersionClipAction,
    {},
  );
  const [handoffState, handoffAction, handoffPending] = useActionState<StudioActionState, FormData>(
    handoffStudioProjectAction,
    {},
  );

  useEffect(() => {
    if (modeState.ok) router.refresh();
  }, [modeState, router]);

  useEffect(() => {
    if (saveState.ok && saveState.versionId) {
      router.push(`/studio/browser/${project.id}?version=${saveState.versionId}`);
      router.refresh();
    }
  }, [saveState, router, project.id]);

  useEffect(() => {
    if (aiState.ok && aiState.versionId) {
      router.push(`/studio/browser/${project.id}?version=${aiState.versionId}`);
      router.refresh();
    }
  }, [aiState, router, project.id]);

  useEffect(() => {
    if (inspectState.message || inspectState.error) router.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspectState]);

  useEffect(() => {
    if (renderState.ok || renderState.error) router.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderState]);

  const sourceLabel = (source: string) =>
    source === "ai_repair"
      ? "AI repair"
      : source === "ai"
        ? "AI"
        : source === "template"
          ? "Template"
          : "Manual";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 rounded-[24px] p-5 glass lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-[24px] font-extrabold tracking-[-0.03em]">
              {project.name}
            </h1>
            <span className="rounded-full border border-border-strong bg-white/60 px-2.5 py-1 text-[11px] font-semibold tracking-wider text-muted uppercase">
              {project.kind.replace(/_/g, " ")}
            </span>
            <span
              className={
                mode === "ai"
                  ? "rounded-full bg-orange-500/15 px-2.5 py-1 text-[11px] font-semibold tracking-wider text-orange-600 uppercase"
                  : "rounded-full bg-slate-500/15 px-2.5 py-1 text-[11px] font-semibold tracking-wider text-slate-600 uppercase"
              }
            >
              {mode === "ai" ? "AI control" : "Manual control"}
            </span>
            <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold tracking-wider text-emerald-700 uppercase">
              {project.status}
            </span>
          </div>
          <p className="mt-1.5 max-w-2xl text-sm text-muted">
            {project.brief ||
              project.description ||
              "Use the AI agent or edit the code, inspect the real browser frame, then render or hand off to Autopilot."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form action={modeAction}>
            <input type="hidden" name="projectId" value={project.id} />
            <input type="hidden" name="mode" value={mode === "ai" ? "manual" : "ai"} />
            <Button type="submit" variant="secondary" size="sm" disabled={modePending}>
              {mode === "ai" ? (
                <Hand className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Bot className="h-4 w-4" aria-hidden="true" />
              )}
              {modePending
                ? "Switching…"
                : mode === "ai"
                  ? "Take manual control"
                  : "Switch to AI control"}
            </Button>
          </form>
          <form action={handoffAction}>
            <input type="hidden" name="projectId" value={project.id} />
            <input type="hidden" name="versionId" value={selected.id} />
            <Button type="submit" size="sm" disabled={handoffPending}>
              <Upload className="h-4 w-4" aria-hidden="true" />
              {handoffPending ? "Inspecting & planning…" : "Hand to Autopilot"}
            </Button>
          </form>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <FormFeedback state={{ error: modeState.error, message: modeState.message }} />
        <FormFeedback state={{ error: handoffState.error, message: handoffState.message }} />
        {handoffState.runId && (
          <Link
            href={`/productions/${handoffState.runId}`}
            className="flex items-center gap-2 rounded-xl border border-success/30 bg-success/10 px-3 py-2 text-sm font-semibold text-success hover:underline"
          >
            <Play className="h-4 w-4" aria-hidden="true" /> Open production run{" "}
            {handoffState.runId.slice(0, 8)} →
          </Link>
        )}
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        {/* ── Preview column ─────────────────────────────────────────────── */}
        <div className="flex flex-col gap-6">
          <section className="rounded-[24px] p-5 glass">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
                Live preview (sandboxed)
              </h2>
              <div className="flex gap-2">
                <form action={inspectAction}>
                  <input type="hidden" name="projectId" value={project.id} />
                  <input type="hidden" name="versionId" value={selected.id} />
                  <Button type="submit" variant="secondary" size="sm" disabled={inspectPending}>
                    <Camera className="h-4 w-4" aria-hidden="true" />
                    {inspectPending ? "Inspecting…" : "Inspect 5 frames"}
                  </Button>
                </form>
              </div>
            </div>
            {previewError ? (
              <div className="rounded-[18px] border border-danger/30 bg-danger/10 p-4 text-sm text-danger">
                {previewError}
              </div>
            ) : (
              <div
                ref={previewWrapRef}
                className="relative overflow-hidden rounded-[18px] border border-white/60 bg-black shadow-[inset_0_2px_10px_rgba(0,0,0,0.45)]"
                style={{ aspectRatio: `${selected.width} / ${selected.height}` }}
              >
                <iframe
                  key={`${selected.id}-preview`}
                  srcDoc={previewHtml}
                  sandbox="allow-scripts"
                  title={`${project.name} live preview`}
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: selected.width,
                    height: selected.height,
                    border: 0,
                    transform: `scale(${previewScale})`,
                    transformOrigin: "top left",
                  }}
                />
              </div>
            )}
            <p className="mt-2 text-xs text-subtle">
              Live preview runs in a sandboxed iframe with no same-origin, network, storage or
              parent access. “Inspect 5 frames” runs the multi-frame studio_inspect engine in the
              isolated browser-renderer (opening, early, midpoint, late and closing frames +
              text/motion/runtime diagnostics).
            </p>
            <FormFeedback
              className="mt-3"
              state={{ error: inspectState.error, message: inspectState.message }}
            />
            {diagnosis && (
              <div className="mt-3 rounded-[16px] border border-border bg-white/55 p-3 text-xs text-muted">
                <div className="flex flex-wrap items-center gap-3 font-semibold">
                  <span className={diagnosis.ok ? "text-emerald-700" : "text-danger"}>
                    {diagnosis.ok ? "Inspection passed" : "Inspection failed"}
                  </span>
                  {diagnosis.multiFrame ? (
                    <>
                      <span>{diagnosis.frames.length} sampled frame(s)</span>
                      <span>non-blank: {diagnosis.nonBlank ? "all" : "no"}</span>
                      <span>
                        motion:{" "}
                        {diagnosis.motionProgressed === null
                          ? "n/a"
                          : diagnosis.motionProgressed
                            ? `progressed (max Δ ${Number(diagnosis.motionMaxDiff ?? 0).toFixed(1)}/255)`
                            : "not progressing"}
                      </span>
                      <span>
                        text issues: overflow {diagnosis.textOverflow} · clipped{" "}
                        {diagnosis.textOffscreen} · tiny {diagnosis.tinyText}
                      </span>
                    </>
                  ) : (
                    <>
                      <span>non-blank: {diagnosis.nonBlank ? "yes" : "no"}</span>
                      <span>
                        luma {diagnosis.meanLuma.toFixed(1)} ± {diagnosis.lumaStdDev.toFixed(1)}
                      </span>
                    </>
                  )}
                  <span>{diagnosis.canvasCount} canvas</span>
                  <span>{diagnosis.elementCount} DOM elements</span>
                </div>
                {diagnosis.summary && (
                  <p className="mt-2 text-[11px] text-muted">{diagnosis.summary}</p>
                )}
                {diagnosis.multiFrame && diagnosis.frames.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                    {diagnosis.frames.map((frame) => (
                      <span
                        key={`${frame.frame}-${frame.ratio}`}
                        className={`rounded-full border px-2 py-0.5 ${frame.ok ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-800" : "border-danger/30 bg-danger/10 text-danger"}`}
                        title={`frame ${frame.frame} (${Math.round(frame.ratio * 100)}%), luma ${frame.meanLuma.toFixed(1)} ± ${frame.lumaStdDev.toFixed(1)}${frame.diff === null ? "" : `, Δ ${frame.diff.toFixed(1)}`}`}
                      >
                        {Math.round(frame.ratio * 100)}% · {frame.nonBlank ? "visible" : "blank"} ·
                        Δ{frame.diff === null ? "—" : frame.diff.toFixed(1)}
                      </span>
                    ))}
                  </div>
                )}
                {diagnosis.defects.length > 0 && (
                  <ul className="mt-2 space-y-1 text-[11px]">
                    {diagnosis.defects.slice(0, 6).map((defect, index) => (
                      <li
                        key={`${defect.code}-${index}`}
                        className={defect.severity === "warning" ? "text-amber-700" : "text-danger"}
                      >
                        {defect.frame !== null
                          ? `frame ${defect.frame}${defect.ratio !== null ? ` (${Math.round(defect.ratio * 100)}%)` : ""}: `
                          : ""}
                        {defect.message}
                      </li>
                    ))}
                  </ul>
                )}
                {diagnosis.errors.length > 0 && (
                  <p className="mt-2 font-mono text-[11px] text-danger">
                    Errors: {diagnosis.errors.slice(0, 3).join(" | ")}
                  </p>
                )}
                {diagnosis.runtimeError && (
                  <p className="mt-2 font-mono text-[11px] text-danger">
                    Runtime: {diagnosis.runtimeError.slice(0, 400)}
                  </p>
                )}
                {diagnosis.domText && (
                  <p className="mt-2 line-clamp-3 font-mono text-[11px]">
                    DOM text: {diagnosis.domText}
                  </p>
                )}
              </div>
            )}
          </section>

          <section className="rounded-[24px] p-5 glass">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
                Browser-renderer screenshot
              </h2>
              <span className="text-xs text-subtle">
                {selected.previewStatus === "done"
                  ? "saved PNG in browser-renders"
                  : selected.previewStatus === "queued" || selected.previewStatus === "rendering"
                    ? "preview queued / rendering"
                    : "not captured"}
              </span>
            </div>
            {previewImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewImageUrl}
                alt={`Captured preview of ${project.name}`}
                className="w-full rounded-[16px] border border-white/60 bg-[#0d1020]"
              />
            ) : (
              <div className="flex aspect-video items-center justify-center rounded-[16px] border border-dashed border-border-strong bg-white/40 text-sm text-muted">
                Click “Capture screenshot” to render a real browser frame and inspect it.
              </div>
            )}
          </section>

          <section className="rounded-[24px] p-5 glass">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
                Rendered clip {selected.clipStatus === "done" ? "— validated" : ""}
              </h2>
              <form action={renderAction}>
                <input type="hidden" name="projectId" value={project.id} />
                <input type="hidden" name="versionId" value={selected.id} />
                <Button type="submit" variant="accent" size="sm" disabled={renderPending}>
                  <Film className="h-4 w-4" aria-hidden="true" />
                  {renderPending ? "Rendering frames…" : "Render clip (MP4)"}
                </Button>
              </form>
            </div>
            {clipUrl ? (
              <video
                src={clipUrl}
                controls
                className="w-full rounded-[16px] border border-white/60 bg-black"
              />
            ) : (
              <div className="flex aspect-video items-center justify-center rounded-[16px] border border-dashed border-border-strong bg-white/40 text-sm text-muted">
                Render this version with the deterministic browser frame renderer to produce an MP4
                clip in browser-renders.
              </div>
            )}
            <FormFeedback
              className="mt-3"
              state={{ error: renderState.error, message: renderState.message }}
            />
            {selected.clipMediaProbe && (
              <p className="mt-2 text-xs text-muted">
                Probe: {String(selected.clipMediaProbe.width ?? "?")}×
                {String(selected.clipMediaProbe.height ?? "?")} ·{" "}
                {Number(selected.clipMediaProbe.fps ?? 0)}fps ·{" "}
                {Number(selected.clipMediaProbe.durationSeconds ?? 0).toFixed(3)}s ·{" "}
                {String(selected.clipMediaProbe.videoCodec ?? "h264")} ·{" "}
                {String(selected.clipMediaProbe.bytes ?? 0)} bytes
              </p>
            )}
            <p className="mt-2 text-xs text-subtle">
              Handoff uses the selected version: it re-inspects the latest saved code, then starts a
              real production run where scene 1 is this clip and the rest
              (storyboard/narration/images/FFmpeg mix) is planned by the AI Director and executed by
              the orchestrator.
            </p>
          </section>
        </div>

        {/* ── Control / versions column ─────────────────────────────────── */}
        <div className="flex flex-col gap-6">
          <section className="rounded-[24px] p-5 glass">
            <div className="mb-3 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-orange-500" aria-hidden="true" />
              <h2 className="text-base font-bold tracking-tight">AI change request</h2>
            </div>
            {mode !== "ai" ? (
              <p className="rounded-xl border border-border bg-white/50 px-3 py-2 text-sm text-muted">
                You are in manual control. Switch to AI control above to ask the agent for changes;
                manual saves always create a new version.
              </p>
            ) : (
              <form action={aiAction} className="flex flex-col gap-3">
                <input type="hidden" name="projectId" value={project.id} />
                <input type="hidden" name="baseVersionId" value={selected.id} />
                <textarea
                  name="prompt"
                  className={`${FIELD} min-h-[78px] resize-y`}
                  required
                  maxLength={1500}
                  value={aiPrompt}
                  onChange={(event) => setAiPrompt(event.target.value)}
                  placeholder="e.g. Change the headline to 'Small habits, big change', make the palette warmer, and add a rising bar on the right."
                />
                <Button type="submit" disabled={aiPending}>
                  <Bot className="h-4 w-4" aria-hidden="true" />
                  {aiPending
                    ? "AI editing, inspecting & repairing…"
                    : "Ask AI to change this scene"}
                </Button>
                <FormFeedback state={{ error: aiState.error, message: aiState.message }} />
                {aiState.report && (
                  <pre className="max-h-40 overflow-auto rounded-xl border border-border bg-white/55 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                    {aiState.report}
                  </pre>
                )}
              </form>
            )}
          </section>

          <section className="rounded-[24px] p-5 glass">
            <div className="mb-3 flex items-center gap-2">
              <Code2 className="h-4 w-4 text-orange-500" aria-hidden="true" />
              <h2 className="text-base font-bold tracking-tight">
                Edit project — v{selected.versionNumber} ({sourceLabel(selected.source)})
              </h2>
            </div>
            <form action={saveAction} className="flex flex-col gap-3">
              <input type="hidden" name="projectId" value={project.id} />
              <input type="hidden" name="parentVersionId" value={selected.id} />
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold tracking-wider text-subtle uppercase">
                    Title
                  </label>
                  <input
                    name="title"
                    className={FIELD}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    maxLength={200}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold tracking-wider text-subtle uppercase">
                    Subtitle
                  </label>
                  <input
                    name="subtitle"
                    className={FIELD}
                    value={subtitle}
                    onChange={(e) => setSubtitle(e.target.value)}
                    maxLength={400}
                  />
                </div>
              </div>
              <div className="flex gap-1.5" role="tablist" aria-label="Project files">
                {(["html", "css", "js"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={tab === key}
                    onClick={() => setTab(key)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-bold tracking-wider uppercase transition ${tab === key ? "bg-[#171a30] text-white" : "bg-white/60 text-muted hover:text-foreground"}`}
                  >
                    {key === "html" ? "HTML snippet" : key === "css" ? "CSS" : "JavaScript"}
                  </button>
                ))}
                <span className="ml-auto self-center text-[11px] text-subtle">
                  active packages:{" "}
                  {selected.packages.length ? selected.packages.join(", ") : "none"}
                </span>
              </div>
              <div className="relative">
                <label htmlFor="studio-code" className="sr-only">
                  {tab}
                </label>
                <textarea
                  id="studio-code"
                  value={tab === "html" ? html : tab === "css" ? css : js}
                  onChange={(e) => {
                    if (tab === "html") setHtml(e.target.value);
                    else if (tab === "css") setCss(e.target.value);
                    else setJs(e.target.value);
                  }}
                  spellCheck={false}
                  className={`${CODE_AREA} h-[300px] resize-y`}
                />
                <input type="hidden" name="html" value={html} />
                <input type="hidden" name="css" value={css} />
                <input type="hidden" name="js" value={js} />
              </div>
              <div>
                <span className="mb-1.5 block text-[11px] font-semibold tracking-wider text-subtle uppercase">
                  In-page packages
                </span>
                <div className="flex flex-wrap gap-2">
                  {["gsap", "three", "react", "pixi", "anime"].map((pkg) => (
                    <label
                      key={pkg}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                        packages.includes(pkg)
                          ? "border-orange-500/50 bg-orange-500/10 text-orange-800"
                          : "border-border bg-white/50 text-muted hover:text-foreground"
                      }`}
                    >
                      <input
                        type="checkbox"
                        name="packages"
                        value={pkg}
                        checked={packages.includes(pkg)}
                        onChange={(event) =>
                          setPackages((current) =>
                            event.target.checked
                              ? [...current, pkg]
                              : current.filter((item) => item !== pkg),
                          )
                        }
                        className="h-3.5 w-3.5 accent-orange-500"
                      />
                      {pkg}
                    </label>
                  ))}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-subtle">
                  Only checked runtimes are inlined into the scene. Declare
                  PixiJS/Anime.js/Three.js/GSAP here when your code uses window.PIXI / window.anime
                  / window.THREE / window.gsap. React exposes window.React and window.ReactDOM. Keep
                  the page self-contained — no import statements.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" disabled={savePending}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  {savePending ? "Saving version…" : "Save as new version"}
                </Button>
                <span className="text-xs text-subtle">
                  Saving switches the project to manual control; history is immutable.
                </span>
              </div>
              {(packages.includes("three") || packages.includes("pixi")) && (
                <p className="text-xs text-amber-700">
                  WebGL scene: rendering depends on WebGL support in the isolated Chromium; capture
                  a preview to verify the frame is not blank.
                </p>
              )}
              <FormFeedback state={{ error: saveState.error, message: saveState.message }} />
            </form>
          </section>

          <section className="rounded-[24px] p-5 glass">
            <div className="mb-3 flex items-center gap-2">
              <History className="h-4 w-4 text-orange-500" aria-hidden="true" />
              <h2 className="text-base font-bold tracking-tight">Version history</h2>
            </div>
            <div className="flex max-h-[260px] flex-col gap-2 overflow-auto pr-1">
              {versions.map((version) => (
                <Link
                  key={version.id}
                  href={`/studio/browser/${project.id}?version=${version.id}`}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-sm transition ${version.id === selected.id ? "border-orange-400/60 bg-orange-50/80 font-semibold" : "border-border bg-white/45 hover:bg-white/70"}`}
                >
                  <span className="min-w-0">
                    <span className="block truncate">
                      v{version.versionNumber} · {version.label || sourceLabel(version.source)}
                    </span>
                    <span className="block text-[11px] text-subtle">
                      {new Date(version.createdAt).toLocaleString()} · {sourceLabel(version.source)}
                    </span>
                  </span>
                  <span className="flex shrink-0 gap-1.5 text-[10px] font-semibold tracking-wider uppercase">
                    <span
                      className={
                        version.previewStatus === "done" ? "text-emerald-700" : "text-subtle"
                      }
                    >
                      preview:{version.previewStatus}
                    </span>
                    <span
                      className={version.clipStatus === "done" ? "text-emerald-700" : "text-subtle"}
                    >
                      clip:{version.clipStatus}
                    </span>
                  </span>
                </Link>
              ))}
            </div>
            <p className="mt-2 text-xs text-subtle">
              Selecting an older version opens it read-only as a base; saving or asking AI creates a
              new version from it.
            </p>
          </section>

          <section className="rounded-[24px] p-5 glass">
            <div className="mb-3 flex items-center gap-2">
              <Bot className="h-4 w-4 text-orange-500" aria-hidden="true" />
              <h2 className="text-base font-bold tracking-tight">Agent runs</h2>
            </div>
            {agentRuns.length === 0 ? (
              <p className="text-sm text-muted">No AI runs yet for this project.</p>
            ) : (
              <div className="flex max-h-[320px] flex-col gap-3 overflow-auto pr-1">
                {agentRuns.map((run) => (
                  <div
                    key={run.id}
                    className="rounded-xl border border-border bg-white/50 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2 font-semibold">
                      {run.status === "succeeded" ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                      ) : (
                        <CircleAlert className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                      )}
                      <span className="tracking-wider uppercase">{run.mode}</span>
                      <span>{run.status}</span>
                      <span className="text-subtle">{run.attempts} attempt(s)</span>
                      <span className="ml-auto text-subtle">
                        {new Date(run.createdAt).toLocaleString()}
                      </span>
                    </div>
                    {run.error && <p className="mt-1 text-danger">{run.error}</p>}
                    <pre className="mt-2 max-h-32 overflow-auto font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-muted">
                      {run.report || "(no report)"}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
