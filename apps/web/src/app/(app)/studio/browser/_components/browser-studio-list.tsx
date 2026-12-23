"use client";

import Link from "next/link";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Copy, Layers, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import {
  createBlankProjectAction,
  createTemplateProjectAction,
  duplicateStudioProjectAction,
  generateAiProjectAction,
  type StudioActionState,
} from "../actions";

interface TemplateOption {
  id: string;
  name: string;
  description: string;
  category: string;
  defaultDurationSeconds: number;
}

interface ProjectCard {
  id: string;
  name: string;
  description: string;
  kind: string;
  controlMode: "ai" | "manual";
  status: string;
  versionCount: number;
  versionNumber: number;
  previewUrl: string | null;
  clipUrl: string | null;
  updatedAt: string;
}

interface Props {
  templates: TemplateOption[];
  projects: ProjectCard[];
}

const FIELD =
  "neo-field w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground placeholder:text-subtle focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none";

function OpenOnSuccess({ state }: { state: StudioActionState }) {
  const router = useRouter();
  useEffect(() => {
    if (state.ok && state.projectId) {
      router.push(`/studio/browser/${state.projectId}`);
    }
  }, [state, router]);
  return null;
}

function ProjectCardView({ project }: { project: ProjectCard }) {
  const router = useRouter();
  const [dupState, dupAction, dupPending] = useActionState<StudioActionState, FormData>(
    duplicateStudioProjectAction,
    {},
  );
  useEffect(() => {
    if (dupState.ok && dupState.projectId) {
      router.push(`/studio/browser/${dupState.projectId}`);
      router.refresh();
    }
  }, [dupState, router]);
  return (
    <article className="flex flex-col overflow-hidden rounded-[24px] glass">
      <Link href={`/studio/browser/${project.id}`} className="group block">
        <div className="flex aspect-video items-center justify-center overflow-hidden border-b border-white/60 bg-[#0d1020]">
          {project.previewUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={project.previewUrl}
              alt={`Preview of ${project.name}`}
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-white/55">
              <Sparkles className="h-8 w-8" aria-hidden="true" />
              <span className="text-xs tracking-wider uppercase">Preview pending</span>
            </div>
          )}
        </div>
      </Link>
      <div className="flex flex-1 flex-col gap-3 p-5">
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold tracking-wider uppercase">
          <span className="rounded-full border border-border-strong bg-white/60 px-2.5 py-1 text-muted">
            {project.kind.replace(/_/g, " ")}
          </span>
          <span
            className={
              project.controlMode === "ai"
                ? "rounded-full bg-orange-500/15 px-2.5 py-1 text-orange-600"
                : "rounded-full bg-slate-500/15 px-2.5 py-1 text-slate-600"
            }
          >
            {project.controlMode === "ai" ? "AI control" : "Manual control"}
          </span>
          <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-emerald-700">
            {project.status}
          </span>
        </div>
        <Link
          href={`/studio/browser/${project.id}`}
          className="text-lg font-bold tracking-tight text-foreground hover:text-orange-600"
        >
          {project.name}
        </Link>
        <p className="line-clamp-2 text-sm text-muted">
          {project.description || "No description yet."}
        </p>
        <div className="mt-auto flex items-center justify-between gap-2 pt-2">
          <span className="text-xs text-subtle">
            {project.versionCount} version{project.versionCount === 1 ? "" : "s"} · v
            {project.versionNumber} · {new Date(project.updatedAt).toLocaleDateString()}
          </span>
          <div className="flex items-center gap-2">
            <form action={dupAction}>
              <input type="hidden" name="projectId" value={project.id} />
              <Button
                type="submit"
                variant="ghost"
                size="sm"
                disabled={dupPending}
                title="Duplicate project"
              >
                <Copy className="h-4 w-4" aria-hidden="true" />
                {dupPending ? "…" : "Duplicate"}
              </Button>
            </form>
            <Link href={`/studio/browser/${project.id}`}>
              <Button variant="secondary" size="sm">
                Open <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </Link>
          </div>
        </div>
        {dupState.error && <p className="text-xs text-danger">{dupState.error}</p>}
      </div>
    </article>
  );
}

export function BrowserStudioList({ templates, projects }: Props) {
  const router = useRouter();
  const first = templates[0];
  const [templateState, templateAction, templatePending] = useActionState<
    StudioActionState,
    FormData
  >(createTemplateProjectAction, {});
  const [aiState, aiAction, aiPending] = useActionState<StudioActionState, FormData>(
    generateAiProjectAction,
    {},
  );
  const [blankState, blankAction, blankPending] = useActionState<StudioActionState, FormData>(
    createBlankProjectAction,
    {},
  );
  useEffect(() => {
    if (templateState.ok && templateState.projectId) {
      router.push(`/studio/browser/${templateState.projectId}`);
      router.refresh();
    }
  }, [templateState, router]);
  useEffect(() => {
    if (blankState.ok && blankState.projectId) {
      router.push(`/studio/browser/${blankState.projectId}`);
      router.refresh();
    }
  }, [blankState, router]);
  useEffect(() => {
    if (aiState.ok && aiState.projectId) {
      router.push(`/studio/browser/${aiState.projectId}`);
      router.refresh();
    }
  }, [aiState, router]);

  return (
    <div className="flex flex-col gap-8">
      <div className="grid gap-6 lg:grid-cols-[1.05fr_0.95fr]">
        <section className="rounded-[24px] p-6 glass">
          <div className="mb-1 flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-orange-500" aria-hidden="true" />
            <h2 className="text-base font-bold tracking-tight">
              Autopilot — generate a scene with AI
            </h2>
          </div>
          <p className="mb-4 text-sm text-muted">
            The AI Browser Agent writes a self-contained animation, captures a preview screenshot in
            the isolated browser, detects errors/blank frames, repairs code, and renders the
            validated clip. It has no shell, filesystem or network tools.
          </p>
          <form action={aiAction} className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-[1fr_150px]">
              <input
                name="name"
                className={FIELD}
                placeholder="Project title (optional)"
                maxLength={120}
              />
              <select name="kind" className={FIELD} defaultValue="infographic">
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
                <option value="custom">Custom (designer&apos;s choice)</option>
              </select>
            </div>
            <textarea
              name="prompt"
              className={`${FIELD} min-h-[88px] resize-y`}
              required
              maxLength={2000}
              placeholder="Describe the animation: topic, message, visual style, mood, key elements... e.g. 'A bold kinetic typography scene for a 6-second science explainer: Water never disappears, it changes form and moves around.'"
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={aiPending}>
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                {aiPending ? "AI is creating, inspecting & rendering…" : "Generate with Autopilot"}
              </Button>
              <span className="text-xs text-subtle">
                Uses the workspace chat model; real browser render required.
              </span>
            </div>
            {aiPending && (
              <p className="text-xs text-muted">
                Autopilot is running (LLM + browser inspection + repair + clip render). This can
                take 1–3 minutes.
              </p>
            )}
            <FormFeedback
              state={{ error: aiState.error, message: aiState.ok ? aiState.message : undefined }}
            />
            {aiState.report && (
              <pre className="max-h-48 overflow-auto rounded-xl border border-border bg-white/55 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                {aiState.report}
              </pre>
            )}
            {!aiState.ok && aiState.projectId && (
              <Link
                className="text-sm font-semibold text-orange-600 hover:underline"
                href={`/studio/browser/${aiState.projectId}`}
              >
                Open the draft project in Interactive Studio →
              </Link>
            )}
          </form>
        </section>

        <div className="flex flex-col gap-6">
          <section className="rounded-[24px] p-6 glass">
            <div className="mb-1 flex items-center gap-2">
              <Layers className="h-5 w-5 text-orange-500" aria-hidden="true" />
              <h2 className="text-base font-bold tracking-tight">
                Interactive Studio — start from a working template
              </h2>
            </div>
            <p className="mb-4 text-sm text-muted">
              Each template is an original, self-contained browser animation. Open it to preview
              live, edit HTML/CSS/JS, capture a screenshot, render a clip, or hand it to Autopilot
              for production.
            </p>
            <form action={templateAction} className="flex flex-col gap-3">
              <div className="grid gap-3 sm:grid-cols-[1fr_150px]">
                <input
                  name="name"
                  className={FIELD}
                  placeholder="Project title (optional)"
                  maxLength={120}
                />
                <input
                  name="durationSeconds"
                  type="number"
                  min={1}
                  max={30}
                  defaultValue={first?.defaultDurationSeconds ?? 6}
                  className={FIELD}
                  aria-label="Duration seconds"
                />
              </div>
              <select
                name="templateId"
                className={FIELD}
                defaultValue={first?.id ?? "stick-figure"}
                aria-label="Template"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} — {t.category}
                  </option>
                ))}
              </select>
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" variant="accent" disabled={templatePending}>
                  <Layers className="h-4 w-4" aria-hidden="true" />
                  {templatePending ? "Creating…" : "Create template project"}
                </Button>
              </div>
              <FormFeedback
                state={{
                  error: templateState.error,
                  message: templateState.ok ? templateState.message : undefined,
                }}
              />
            </form>
          </section>

          <section className="rounded-[24px] p-6 glass">
            <h2 className="mb-1 text-base font-bold tracking-tight">Blank project</h2>
            <p className="mb-4 text-sm text-muted">
              Start from an editable HTML/CSS/JS scaffold and take manual control.
            </p>
            <form action={blankAction} className="flex flex-col gap-3">
              <input
                name="name"
                className={FIELD}
                required
                placeholder="Scene title"
                maxLength={120}
              />
              <input
                name="brief"
                className={FIELD}
                placeholder="Optional brief / notes"
                maxLength={2000}
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" variant="secondary" disabled={blankPending}>
                  {blankPending ? "Creating…" : "Create blank project"}
                </Button>
              </div>
              <FormFeedback
                state={{
                  error: blankState.error,
                  message: blankState.ok ? blankState.message : undefined,
                }}
              />
            </form>
          </section>
        </div>
      </div>

      <section>
        <div className="mb-4 flex items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold tracking-tight">Your Browser Studio projects</h2>
            <p className="text-sm text-muted">
              Saved versions, previews, clips and hand-offs are persisted per workspace.
            </p>
          </div>
        </div>
        {projects.length === 0 ? (
          <div className="flex items-center justify-between gap-4 rounded-[24px] border border-dashed border-border-strong bg-white/40 p-8 text-sm text-muted">
            <span>No projects yet. Create a template project or ask Autopilot for one.</span>
            <OpenOnSuccess state={templateState} />
          </div>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
            {projects.map((project) => (
              <ProjectCardView key={project.id} project={project} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
