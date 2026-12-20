import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ProductionStageRecord, UsageRecord } from "@imagineer/production";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button, buttonClassName } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { getProductionRunDetail } from "@/lib/production/service";
import { getProductionWorkers } from "@/lib/production/worker-runtime";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import {
  cancelProductionFormAction,
  regenerateStageFormAction,
  retryStageFormAction,
} from "../actions";
import { ProductionLive } from "../_components/production-live";

export const metadata: Metadata = { title: "Production" };
export const maxDuration = 60;

function toneForStatus(status: string): NonNullable<BadgeProps["tone"]> {
  switch (status) {
    case "awaiting_review":
    case "succeeded":
      return "success";
    case "failed":
      return "danger";
    case "planning":
    case "running":
    case "waiting":
      return "orange";
    default:
      return "neutral";
  }
}

function labelForStage(status: string): string {
  switch (status) {
    case "pending":
      return "Pending";
    case "running":
      return "Running";
    case "waiting":
      return "Waiting";
    case "succeeded":
      return "Succeeded";
    case "failed":
      return "Failed";
    case "skipped":
      return "Skipped";
    case "canceled":
      return "Canceled";
    default:
      return status;
  }
}

function labelForRun(status: string): string {
  switch (status) {
    case "planning":
      return "Planning";
    case "running":
      return "Running";
    case "awaiting_review":
      return "Awaiting review";
    case "failed":
      return "Failed";
    case "canceled":
      return "Canceled";
    default:
      return status;
  }
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "—"
    : `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : date.toISOString().slice(11, 19);
}

function fmtDuration(ms: number | null): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function fmtUsage(usage: UsageRecord[]): string {
  return usage
    .map(
      (item) =>
        `${item.operation} (${item.provider}${item.model ? ` / ${item.model}` : ""}): ${item.input}+${item.output} ${item.unit}${item.costUsd != null ? ` · $${item.costUsd}` : " · unpriced"}`,
    )
    .join(" · ");
}

function StageDetails({ stage }: { stage: ProductionStageRecord }) {
  const output = stage.output ?? {};
  if (stage.type === "assets") {
    const images = Array.isArray(output.images) ? output.images : [];
    return (
      <p className="mt-2 text-xs text-muted">
        Generated {images.length} of {String(output.totalScenes ?? "?")} scene image(s) and placed
        them in the composition.
      </p>
    );
  }
  if (stage.type === "narration") {
    const segments = Array.isArray(output.segments) ? output.segments : [];
    const voice =
      output.voice && typeof output.voice === "object"
        ? (output.voice as Record<string, unknown>)
        : null;
    return (
      <p className="mt-2 text-xs text-muted">
        {segments.length} of {String(output.totalScenes ?? "?")} narration take(s) placed
        {voice && typeof voice.voiceName === "string"
          ? ` · voice: ${voice.voiceName}${voice.provider ? ` (${String(voice.provider)})` : ""}`
          : ""}
        .
      </p>
    );
  }
  if (stage.type === "quality_check") {
    const checks = Array.isArray(output.checks)
      ? (output.checks as Array<{
          name: string;
          ok: boolean;
          severity: string;
          detail: string;
        }>)
      : [];
    if (checks.length === 0) return null;
    return (
      <ul className="mt-2 flex flex-col gap-1 text-xs text-muted">
        {checks.map((check) => (
          <li key={check.name} className="flex flex-wrap items-baseline gap-2">
            <span
              className={
                check.ok
                  ? "text-success"
                  : check.severity === "error"
                    ? "text-danger"
                    : "text-warning"
              }
            >
              {check.ok ? "PASS" : check.severity === "error" ? "FAIL" : "WARN"}
            </span>
            <span className="font-mono">{check.name}</span>
            <span>{check.detail}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (stage.type === "render") {
    return (
      <p className="mt-2 text-xs text-muted">
        Render job <span className="font-mono">{String(output.jobId ?? "—")}</span>
        {output.status ? ` · ${String(output.status)}` : ""}
        {output.outputPath ? ` · ${String(output.outputPath)}` : ""}
      </p>
    );
  }
  if (stage.type === "delivery") {
    const deliverables = Array.isArray(output.deliverables) ? output.deliverables : [];
    return (
      <p className="mt-2 text-xs text-muted">
        Packaged {deliverables.length} deliverable(s). Status:{" "}
        {String(output.status ?? "awaiting_review")} — not published.
      </p>
    );
  }
  if (stage.type === "editing") {
    return (
      <p className="mt-2 text-xs text-muted">
        Composition <span className="font-mono">{String(output.compositionId ?? "—")}</span> ·{" "}
        {String(output.sceneCount ?? "?")} scenes · {String(output.totalDurationSeconds ?? "?")}s
      </p>
    );
  }
  if (stage.type === "script" && typeof output.script === "string") {
    return (
      <p className="mt-2 text-xs text-muted">
        {String(output.wordCount ?? 0)} words · about{" "}
        {String(output.estimatedNarrationSeconds ?? "?")}s of narration.
      </p>
    );
  }
  return null;
}

export default async function ProductionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ runId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { runId } = await params;
  const { error } = await searchParams;
  const viewer = await getViewerContext();
  if (!viewer.user) notFound();
  const db = await createClient();
  const detail = await getProductionRunDetail(db, runId);
  if (!detail) notFound();
  const workers = await getProductionWorkers(db, detail.run.workspaceId);

  const {
    run,
    stages,
    events,
    assets,
    profile,
    videoUrl,
    posterUrl,
    usage,
    cost,
    totalCostUsd,
    retries,
    totalDurationMs,
  } = detail;
  const active = run.status === "planning" || run.status === "running";
  const succeededCount = stages.filter((stage) => stage.status === "succeeded").length;
  const skippedCount = stages.filter((stage) => stage.status === "skipped").length;
  const failedCount = stages.filter((stage) => stage.status === "failed").length;
  const videoDeliverable = run.deliverables.find((item) => item.kind === "video");
  const renderStage = stages.find((stage) => stage.type === "render");
  const renderJobId =
    renderStage?.output && typeof renderStage.output.jobId === "string"
      ? renderStage.output.jobId
      : (videoDeliverable?.renderJobId ?? null);

  return (
    <>
      <PageHeader
        title={run.title}
        description={run.plan?.summary || run.topic}
        actions={
          <>
            <Link
              href="/productions"
              className={buttonClassName({ variant: "secondary", size: "sm" })}
            >
              All productions
            </Link>
            {active && (
              <form action={cancelProductionFormAction}>
                <input type="hidden" name="runId" value={run.id} />
                <Button type="submit" variant="danger" size="sm">
                  Cancel production
                </Button>
              </form>
            )}
          </>
        }
      />

      {error && <FormFeedback state={{ error }} className="mb-4" />}

      <div className="flex flex-col gap-6">
        <ProductionLive
          key={run.id}
          runId={run.id}
          initialStatus={run.status}
          initialProgress={run.progress}
          initialWorkerOnline={workers.onlineCount > 0}
          initialWorkerCount={workers.onlineCount}
        />

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-[24px] p-5 glass">
            <p className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">Status</p>
            <p className="mt-2">
              <Badge tone={toneForStatus(run.status)}>{labelForRun(run.status)}</Badge>
            </p>
            <p className="mt-2 text-xs text-muted">
              {profile ? `${profile.name} · v${profile.version}` : "No channel profile"} ·{" "}
              {run.brief.platform} · {run.brief.durationSeconds}s
            </p>
            <p className="mt-1 text-xs text-muted">Created {fmtDateTime(run.createdAt)}</p>
            {run.replannedFromRunId && (
              <p className="mt-1 text-xs text-muted">
                Auto re-plan of{" "}
                <Link
                  href={`/productions/${run.replannedFromRunId}`}
                  className="font-semibold text-foreground underline underline-offset-2"
                >
                  the failed run
                </Link>
              </p>
            )}
          </div>
          <div className="rounded-[24px] p-5 glass">
            <p className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              Progress
            </p>
            <p className="mt-2 text-2xl font-extrabold tracking-tight text-foreground">
              {Math.round(run.progress * 100)}%
            </p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/60 shadow-[inset_0_2px_4px_rgba(120,125,140,0.25)]">
              <div
                className="h-full rounded-full bg-[linear-gradient(135deg,#ff9a3d,#ff2f45)]"
                style={{ width: `${Math.round(run.progress * 100)}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-muted">
              {succeededCount} done · {skippedCount} skipped · {failedCount} failed · {retries}{" "}
              retry
              {retries === 1 ? "" : "ies"} · {fmtDuration(totalDurationMs)} stage time
            </p>
          </div>
          <div className="rounded-[24px] p-5 glass">
            <p className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              Estimated cost (configured prices)
            </p>
            <p className="mt-2 text-2xl font-extrabold tracking-tight text-foreground">
              {totalCostUsd != null
                ? `$${totalCostUsd.toFixed(4)}`
                : cost.totalRecords > 0
                  ? "Unpriced (not $0)"
                  : "No usage yet"}
            </p>
            <p className="mt-2 text-xs text-muted">{cost.note}</p>
            <p className="mt-1 text-xs text-subtle">
              Actual provider-billed cost: not reported by the API Hub — shown as unknown, never
              zero.
            </p>
            <p className="mt-1 text-xs text-muted">
              {usage.tokensIn.toLocaleString("en-US")} input tokens ·{" "}
              {usage.tokensOut.toLocaleString("en-US")} output tokens
            </p>
            <p className="mt-1 text-xs text-muted">
              Budget:{" "}
              {(() => {
                const b = run.budget;
                const parts: string[] = [];
                if (b.maxCostUsd != null) parts.push(`max $${b.maxCostUsd}`);
                if (b.maxTokens != null)
                  parts.push(`max ${b.maxTokens.toLocaleString("en-US")} tokens`);
                if (b.maxImages != null) parts.push(`max ${b.maxImages} images`);
                if (b.maxNarrationCharacters != null)
                  parts.push(
                    `max ${b.maxNarrationCharacters.toLocaleString("en-US")} narration chars`,
                  );
                parts.push(
                  b.allowUnknownCosts ? "unknown costs allowed" : "unknown costs block a cost cap",
                );
                return parts.join(" · ");
              })()}
            </p>
          </div>
          <div className="rounded-[24px] p-5 glass">
            <p className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">Usage</p>
            <p className="mt-2 text-xs text-muted">
              Images: {usage.images} · Characters narrated:{" "}
              {usage.characters.toLocaleString("en-US")}
            </p>
            <p className="mt-1 text-xs text-muted">
              Providers: {usage.providers.length ? usage.providers.join(", ") : "none yet"}
            </p>
            <p className="mt-1 text-xs text-muted">
              Models: {usage.models.length ? usage.models.join(", ") : "none yet"}
            </p>
            <p className="mt-2 text-xs text-subtle">
              Recorded from actual provider reports and API Hub usage. Nothing is estimated beyond
              configured prices.
            </p>
          </div>
          <div className="rounded-[24px] p-5 glass md:col-span-3">
            <p className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              Cost attribution — estimated by stage
            </p>
            {cost.byStage.length === 0 ? (
              <p className="mt-2 text-xs text-muted">No provider usage recorded yet.</p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-xs">
                  <thead className="tracking-[0.12em] text-subtle uppercase">
                    <tr>
                      <th className="py-2 pr-3 font-semibold">Stage</th>
                      <th className="py-2 pr-3 font-semibold">Providers / models</th>
                      <th className="py-2 pr-3 font-semibold">Usage</th>
                      <th className="py-2 pr-3 font-semibold">Known estimate</th>
                      <th className="py-2 font-semibold">Pricing</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cost.byStage.map((bucket) => (
                      <tr key={bucket.key} className="border-t border-white/40 align-top">
                        <td className="py-2 pr-3 font-semibold text-foreground">{bucket.title}</td>
                        <td className="py-2 pr-3 text-muted">
                          {bucket.providers.join(", ")}
                          {bucket.models.length > 0 ? ` · ${bucket.models.join(", ")}` : ""}
                        </td>
                        <td className="py-2 pr-3 text-muted">
                          {bucket.tokensIn.toLocaleString("en-US")}+
                          {bucket.tokensOut.toLocaleString("en-US")} tokens
                          {bucket.characters > 0
                            ? ` · ${bucket.characters.toLocaleString("en-US")} chars`
                            : ""}
                          {bucket.images > 0 ? ` · ${bucket.images} images` : ""}
                        </td>
                        <td className="py-2 pr-3 text-muted">
                          {bucket.knownCostUsd != null
                            ? `$${bucket.knownCostUsd.toFixed(6)}`
                            : "Unknown"}
                        </td>
                        <td className="py-2 text-muted">
                          {bucket.unpricedRecords === 0
                            ? `${bucket.pricedRecords} priced (estimated)`
                            : `${bucket.unpricedRecords}/${bucket.records} unpriced`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-3 text-xs text-subtle">
              Known estimates are computed from configured API Hub model prices per usage record;
              unpriced records are excluded and shown explicitly. Actual provider invoices are not
              available through the API Hub, so estimated and actual are kept distinct. Never read
              an unknown total as $0.
            </p>
          </div>
        </div>

        {(run.status === "awaiting_review" || run.deliverables.length > 0) && (
          <section className="rounded-[24px] p-6 glass">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
                Final delivery — awaiting human review
              </h2>
              <Badge tone="success">Awaiting review</Badge>
            </div>
            <p className="mt-2 text-sm text-muted">
              The production package is complete. It stays in Awaiting review — nothing is published
              automatically.
            </p>
            {videoDeliverable ? (
              <div className="mt-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  {videoUrl ? (
                    <a href={videoUrl} className={buttonClassName({ size: "sm" })}>
                      Download MP4
                    </a>
                  ) : (
                    <span className="text-xs text-muted">
                      The MP4 link is unavailable right now (the render may still be finalizing).
                      Reload to refresh.
                    </span>
                  )}
                  {posterUrl && (
                    <a
                      href={posterUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={buttonClassName({ variant: "secondary", size: "sm" })}
                    >
                      Open poster
                    </a>
                  )}
                  {renderJobId && (
                    <span className="font-mono text-[11px] text-subtle">
                      render {renderJobId.slice(0, 8)} · {videoDeliverable.path ?? ""}
                    </span>
                  )}
                </div>
                {videoUrl && (
                  <video
                    controls
                    preload="metadata"
                    src={videoUrl}
                    className="aspect-video w-full max-w-3xl rounded-[18px] border border-border bg-[#0e1022]"
                  />
                )}
                <p className="text-xs text-subtle">
                  Download links are short-lived signed URLs (about 60 seconds). Reload the page to
                  get fresh links.
                </p>
              </div>
            ) : (
              <p className="mt-3 text-xs text-muted">
                No video deliverable is attached to this production yet.
              </p>
            )}
            {run.deliverables.length > 0 && (
              <ul className="mt-4 grid gap-2 sm:grid-cols-2">
                {run.deliverables.map((item, index) => (
                  <li
                    key={`${item.kind}-${index}`}
                    className="rounded-[16px] border border-white/70 bg-white/50 px-4 py-3 text-xs"
                  >
                    <span className="font-mono text-[10px] tracking-wide text-subtle uppercase">
                      {item.kind}
                    </span>
                    <p className="mt-0.5 font-semibold text-foreground">{item.title}</p>
                    {item.path && (
                      <p className="mt-0.5 truncate font-mono text-[10px] text-muted">
                        {item.path}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {run.error && (
          <section className="rounded-[20px] border border-danger/25 bg-danger/8 px-5 py-4 text-sm text-danger">
            <p className="font-semibold">Production failed</p>
            <p className="mt-1 text-xs">{run.error}</p>
            <p className="mt-1 text-xs text-muted">
              Fix the cause (see the failed stage below), then retry the stage or regenerate it.
              Completed stages are kept.
            </p>
          </section>
        )}

        <section className="rounded-[24px] p-6 glass">
          <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
            Production plan &amp; AI Director
          </h2>
          <p className="mt-2 text-sm text-foreground">
            {run.plan?.director.mode === "ai" ? "AI planned" : "Planned"} with{" "}
            <span className="font-semibold">{run.plan?.director.model ?? "unknown model"}</span>
            {run.plan?.director.llm ? ` (${run.plan.director.llm})` : ""} ·{" "}
            {run.plan?.format.width ?? "?"}×{run.plan?.format.height ?? "?"} @{" "}
            {run.plan?.format.fps ?? "?"}fps
          </p>
          {run.plan?.capabilities && (
            <p className="mt-1 text-xs text-muted">
              Capabilities in plan: {run.plan.capabilities.join(", ")}
            </p>
          )}
          {run.plan?.director.notes && run.plan.director.notes.length > 0 && (
            <ul className="mt-3 flex flex-col gap-1 text-xs text-muted">
              {run.plan.director.notes.map((note, index) => (
                <li key={index} className="flex gap-2">
                  <span className="text-subtle">•</span>
                  <span>{note}</span>
                </li>
              ))}
            </ul>
          )}
          {run.plan?.director.usage && run.plan.director.usage.length > 0 && (
            <p className="mt-3 text-xs text-subtle">
              Planning usage: {fmtUsage(run.plan.director.usage)}
            </p>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
            Stages · {stages.length}
          </h2>
          {stages.map((stage, index) => (
            <article key={stage.id} className="rounded-[20px] p-5 glass">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-foreground">
                    <span className="font-mono text-[11px] font-normal text-subtle">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    {stage.title}
                    <Badge tone={toneForStatus(stage.status)}>{labelForStage(stage.status)}</Badge>
                    {!stage.required && (
                      <span className="text-[11px] font-normal text-subtle">optional</span>
                    )}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-subtle">
                    {stage.key} · {stage.capability ?? "no capability"} · attempt {stage.attempt}/
                    {stage.maxAttempts}
                    {stage.provider ? ` · ${stage.provider}` : ""}
                    {stage.model ? ` / ${stage.model}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {(stage.status === "failed" ||
                    stage.status === "canceled" ||
                    stage.status === "skipped") && (
                    <form action={retryStageFormAction}>
                      <input type="hidden" name="runId" value={run.id} />
                      <input type="hidden" name="stageKey" value={stage.key} />
                      <Button type="submit" size="sm" variant="secondary">
                        Retry stage
                      </Button>
                    </form>
                  )}
                  {["succeeded", "failed", "skipped", "canceled"].includes(stage.status) && (
                    <form action={regenerateStageFormAction}>
                      <input type="hidden" name="runId" value={run.id} />
                      <input type="hidden" name="stageKey" value={stage.key} />
                      <Button type="submit" size="sm" variant="secondary">
                        Regenerate
                      </Button>
                    </form>
                  )}
                </div>
              </div>
              {stage.status === "skipped" && typeof stage.output?.reason === "string" && (
                <p className="mt-2 text-xs text-muted">Skipped: {stage.output.reason}</p>
              )}
              {stage.error && (
                <p className="mt-2 rounded-[12px] border border-danger/20 bg-danger/8 px-3 py-2 text-xs text-danger">
                  {stage.error}
                </p>
              )}
              <StageDetails stage={stage} />
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                {stage.durationMs != null && <span>Duration {fmtDuration(stage.durationMs)}</span>}
                {stage.costUsd != null && <span>Cost ${stage.costUsd}</span>}
                {stage.usage.length > 0 && <span>Usage {fmtUsage(stage.usage)}</span>}
                {stage.finishedAt && <span>Finished {fmtDateTime(stage.finishedAt)}</span>}
              </div>
            </article>
          ))}
        </section>

        {run.storyboard && (
          <section className="rounded-[24px] p-6 glass">
            <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              Storyboard · {run.storyboard.scenes.length} scenes ·{" "}
              {run.storyboard.totalDurationSeconds}s
            </h2>
            <ol className="mt-4 flex flex-col gap-4">
              {run.storyboard.scenes.map((scene, index) => {
                const shot = scene.shots[0];
                return (
                  <li
                    key={scene.id}
                    className="rounded-[18px] border border-white/70 bg-white/45 p-4"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm font-bold text-foreground">
                        {index + 1}. {scene.title}
                      </p>
                      <span className="text-xs text-muted">
                        {scene.shots.reduce((sum, item) => sum + item.durationSeconds, 0)}s ·{" "}
                        {shot?.transitionIn ?? "fade"}
                      </span>
                    </div>
                    {scene.purpose && <p className="mt-1 text-xs text-muted">{scene.purpose}</p>}
                    {shot?.narration && (
                      <p className="mt-2 text-sm leading-relaxed text-foreground">
                        {shot.narration}
                      </p>
                    )}
                    <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs text-muted sm:grid-cols-2">
                      {shot?.onScreenText && (
                        <div>
                          <dt className="inline font-semibold text-subtle">On screen: </dt>
                          <dd className="inline">{shot.onScreenText}</dd>
                        </div>
                      )}
                      {shot?.visualDirection && (
                        <div>
                          <dt className="inline font-semibold text-subtle">Visual: </dt>
                          <dd className="inline">{shot.visualDirection}</dd>
                        </div>
                      )}
                      {shot?.cameraInstruction && (
                        <div>
                          <dt className="inline font-semibold text-subtle">Camera: </dt>
                          <dd className="inline">{shot.cameraInstruction}</dd>
                        </div>
                      )}
                      {shot?.requiredCapabilities && shot.requiredCapabilities.length > 0 && (
                        <div>
                          <dt className="inline font-semibold text-subtle">Capabilities: </dt>
                          <dd className="inline font-mono text-[10px]">
                            {shot.requiredCapabilities.join(", ")}
                          </dd>
                        </div>
                      )}
                    </dl>
                  </li>
                );
              })}
            </ol>
          </section>
        )}

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-[24px] p-6 glass">
            <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              Execution history · {events.length} events
            </h2>
            <ol className="mt-3 flex max-h-[420px] flex-col gap-2 overflow-y-auto pr-1">
              {events.map((event, index) => (
                <li key={`${event.createdAt ?? "event"}-${index}`} className="flex gap-2 text-xs">
                  <span className="shrink-0 font-mono text-[10px] text-subtle">
                    {fmtTime(event.createdAt)}
                  </span>
                  <span
                    className={`shrink-0 font-semibold ${
                      event.level === "error"
                        ? "text-danger"
                        : event.level === "warn"
                          ? "text-warning"
                          : "text-muted"
                    }`}
                  >
                    {event.stageKey ? `${event.stageKey}:` : "run:"}
                  </span>
                  <span className="min-w-0 text-muted">{event.message}</span>
                </li>
              ))}
            </ol>
          </section>

          <section className="rounded-[24px] p-6 glass">
            <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              Asset registry · {assets.length}
            </h2>
            {assets.length === 0 ? (
              <p className="mt-2 text-xs text-muted">
                No assets registered yet. Generated images, narration and the final video are
                registered here with provenance as the production runs.
              </p>
            ) : (
              <ul className="mt-3 flex flex-col gap-2">
                {assets.map((asset) => (
                  <li
                    key={asset.id}
                    className="rounded-[14px] border border-white/70 bg-white/45 px-3 py-2 text-xs"
                  >
                    <p className="font-semibold text-foreground">
                      <span className="font-mono text-[10px] text-subtle uppercase">
                        {asset.kind}
                      </span>{" "}
                      {asset.name}
                    </p>
                    <p className="mt-0.5 truncate font-mono text-[10px] text-muted">
                      {asset.storage_path ?? asset.library_asset_id ?? asset.id}
                    </p>
                    {asset.storage_bucket && (
                      <p className="text-[10px] text-subtle">
                        {asset.storage_bucket}
                        {asset.mime_type ? ` · ${asset.mime_type}` : ""}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {profile && (
          <section className="rounded-[24px] p-6 glass">
            <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              Channel profile used
            </h2>
            <p className="mt-2 text-sm font-semibold text-foreground">
              {profile.name} · v{profile.version} (approved)
            </p>
            <p className="mt-1 text-xs text-muted">
              {profile.content.audience && `Audience: ${profile.content.audience}. `}
              {profile.content.tone && `Tone: ${profile.content.tone}. `}
              Language: {profile.content.language}. Platform default:{" "}
              {profile.content.defaultPlatform} / {profile.content.aspectRatio} /{" "}
              {profile.content.defaultDurationSeconds}s.
            </p>
            {profile.content.rules.length > 0 && (
              <ul className="mt-2 flex flex-col gap-1 text-xs text-muted">
                {profile.content.rules.map((rule, index) => (
                  <li key={index}>• {rule}</li>
                ))}
              </ul>
            )}
            <Link
              href="/channels"
              className="mt-3 inline-block text-xs font-semibold text-orange-700 hover:underline"
            >
              Manage channel profiles
            </Link>
          </section>
        )}
      </div>
    </>
  );
}
