import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { Layers } from "lucide-react";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Button, buttonClassName } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { hasRoleAtLeast } from "@imagineer/shared";
import { loadCapabilityCatalogue } from "@/lib/production/catalogue";
import { listCapabilityEvaluations } from "@/lib/production/evaluations";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { reviewEvaluationFormAction, runEvaluationsFormAction } from "./actions";

export const metadata: Metadata = { title: "Capability Catalogue" };
export const maxDuration = 60;

const TYPE_ORDER = ["engine", "tool", "skill", "model", "integration", "workflow"] as const;
const TYPE_LABEL: Record<string, string> = {
  engine: "Internal engines",
  tool: "Tools",
  skill: "Skills",
  model: "Models",
  integration: "Integrations (MCP)",
  workflow: "Reusable workflows",
};

function Pill({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "good" | "warn" | "bad" | "info";
}) {
  const classes = {
    neutral: "border-border bg-white/60 text-muted",
    good: "border-success/25 bg-success/10 text-success",
    warn: "border-orange-500/25 bg-orange-500/12 text-orange-700",
    bad: "border-danger/25 bg-danger/10 text-danger",
    info: "border-purple-500/25 bg-purple-500/12 text-purple-700",
  }[tone];
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${classes}`}
    >
      {children}
    </span>
  );
}

function findingTone(status: string): "good" | "warn" | "bad" {
  return status === "pass" ? "good" : status === "warn" ? "warn" : "bad";
}

export default async function CapabilitiesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; evaluated?: string; reviewed?: string }>;
}) {
  const params = await searchParams;
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  let catalogue: Awaited<ReturnType<typeof loadCapabilityCatalogue>> | null = null;
  let evaluations: Awaited<ReturnType<typeof listCapabilityEvaluations>> = [];
  if (workspace) {
    const db = await createClient();
    [catalogue, evaluations] = await Promise.all([
      loadCapabilityCatalogue(db, workspace.id),
      listCapabilityEvaluations(db, workspace.id),
    ]);
  }
  const canEvaluate = Boolean(workspace && viewer.user && hasRoleAtLeast(workspace.role, "member"));
  const isAdmin = Boolean(workspace && hasRoleAtLeast(workspace.role, "admin"));
  const availableCount =
    catalogue?.entries.filter((entry) => entry.availability.available).length ?? 0;
  const unavailableCount = (catalogue?.entries.length ?? 0) - availableCount;

  return (
    <>
      <PageHeader
        title="Capability Catalogue"
        description="The unified, live record of what Imagineer can actually do: internal engines and tools, Skill Library skills, API Hub models, MCP integrations and reusable workflows — with purpose, inputs/outputs, dependencies, compatibility, licensing, hosting, pricing and alternatives. Availability is observed live; external entries require explicit evaluation approval before selection."
        actions={
          <>
            <Link
              href="/blueprints"
              className={buttonClassName({ variant: "secondary", size: "sm" })}
            >
              Capability blueprints
            </Link>
            <Link href="/connectors" className={buttonClassName({ variant: "ghost", size: "sm" })}>
              Connectors
            </Link>
          </>
        }
      />
      {params.error && <FormFeedback state={{ error: params.error }} className="mb-4" />}
      {(params.evaluated || params.reviewed) && (
        <FormFeedback state={{ message: params.evaluated ?? params.reviewed }} className="mb-4" />
      )}

      {!workspace || !catalogue ? (
        <EmptyState
          icon={Layers}
          title="No workspace"
          description="Sign in to a workspace to inspect its live capability catalogue."
        />
      ) : (
        <div className="flex flex-col gap-6">
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {TYPE_ORDER.map((type) => (
              <div key={type} className="rounded-[20px] p-4 glass">
                <p className="text-[11px] font-bold tracking-[0.14em] text-subtle uppercase">
                  {TYPE_LABEL[type]}
                </p>
                <p className="mt-1 text-2xl font-extrabold text-foreground">
                  {catalogue.counts[type]}
                </p>
              </div>
            ))}
          </div>

          <section className="rounded-[24px] p-5 glass">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
                  External capability evaluation
                </h2>
                <p className="mt-1 max-w-3xl text-xs text-muted">
                  Non-builtin skills and MCP connectors are untrusted external content/integrations.
                  The evaluator inspects declared metadata only — it never executes code, downloads
                  packages or calls endpoints — and records findings for compatibility, security,
                  licensing and operations. It never approves anything itself: explicit human
                  approval is required, connectors by an admin. Unapproved entries stay unavailable
                  in the catalogue.
                </p>
              </div>
              <form action={runEvaluationsFormAction}>
                <Button type="submit" variant="secondary" size="sm" disabled={!canEvaluate}>
                  Run static evaluation
                </Button>
              </form>
            </div>
            <p className="mt-2 text-[11px] text-subtle">
              {availableCount} available · {unavailableCount} unavailable · {evaluations.length}{" "}
              evaluation
              {evaluations.length === 1 ? "" : "s"} recorded
              {!canEvaluate ? " · member access required to evaluate" : ""}
            </p>
            {evaluations.length === 0 ? (
              <p className="mt-4 text-sm text-muted">
                No evaluations recorded yet. Run the static evaluation to assess non-builtin skills
                and any MCP connectors.
              </p>
            ) : (
              <ul className="mt-4 flex flex-col gap-3">
                {evaluations.map((evaluation) => {
                  const connectorLocked = evaluation.targetType === "connector" && !isAdmin;
                  return (
                    <li
                      key={evaluation.id}
                      className="rounded-[18px] border border-border bg-white/55 p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-foreground">
                            {evaluation.targetName}
                          </p>
                          <p className="text-[11px] text-subtle">
                            {evaluation.targetType === "connector"
                              ? "MCP connector (external integration)"
                              : "External / workspace skill"}{" "}
                            · <span className="font-mono">{evaluation.targetKey}</span>
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <Pill
                            tone={
                              evaluation.status === "approved"
                                ? "good"
                                : evaluation.status === "rejected"
                                  ? "bad"
                                  : "warn"
                            }
                          >
                            {evaluation.status}
                          </Pill>
                          <Pill
                            tone={
                              evaluation.risk === "high"
                                ? "bad"
                                : evaluation.risk === "medium"
                                  ? "warn"
                                  : "good"
                            }
                          >
                            risk: {evaluation.risk}
                          </Pill>
                          <Pill
                            tone={evaluation.recommendedStatus === "rejected" ? "bad" : "neutral"}
                          >
                            evaluator recommendation:{" "}
                            {evaluation.recommendedStatus === "rejected"
                              ? "reject"
                              : "pending human review"}
                          </Pill>
                        </div>
                      </div>
                      {evaluation.summary && (
                        <p className="mt-2 text-xs text-foreground/80">{evaluation.summary}</p>
                      )}
                      <details className="mt-2">
                        <summary className="cursor-pointer text-xs font-semibold text-foreground/80">
                          Findings ({evaluation.findings.length})
                        </summary>
                        <ul className="mt-2 flex flex-col gap-2">
                          {evaluation.findings.map((finding) => (
                            <li
                              key={`${finding.category}-${finding.id}`}
                              className="rounded-[12px] border border-border bg-white/60 px-3 py-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <Pill tone={findingTone(finding.status)}>{finding.category}</Pill>
                                <span className="font-semibold text-foreground">
                                  {finding.label}
                                </span>
                                <Pill tone={findingTone(finding.status)}>{finding.status}</Pill>
                              </div>
                              <p className="mt-1 text-muted">{finding.detail}</p>
                            </li>
                          ))}
                        </ul>
                      </details>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {evaluation.status === "pending" ? (
                          <>
                            <form action={reviewEvaluationFormAction}>
                              <input type="hidden" name="evaluationId" value={evaluation.id} />
                              <input type="hidden" name="decision" value="approved" />
                              <Button
                                type="submit"
                                size="sm"
                                disabled={!canEvaluate || connectorLocked}
                              >
                                Approve
                              </Button>
                            </form>
                            <form action={reviewEvaluationFormAction}>
                              <input type="hidden" name="evaluationId" value={evaluation.id} />
                              <input type="hidden" name="decision" value="rejected" />
                              <Button
                                type="submit"
                                variant="danger"
                                size="sm"
                                disabled={!canEvaluate || connectorLocked}
                              >
                                Reject
                              </Button>
                            </form>
                            {connectorLocked && (
                              <span className="text-[11px] text-orange-700">
                                Only workspace admins can review external integrations.
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-[11px] text-muted">
                            Reviewed{" "}
                            {evaluation.reviewedAt
                              ? new Date(evaluation.reviewedAt)
                                  .toISOString()
                                  .slice(0, 16)
                                  .replace("T", " ") + " UTC"
                              : "—"}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {TYPE_ORDER.map((type) => {
            const entries = catalogue.entries.filter((entry) => entry.type === type);
            return (
              <section key={type}>
                <h2 className="mb-3 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
                  {TYPE_LABEL[type]} · {entries.length}
                </h2>
                {entries.length === 0 ? (
                  <p className="rounded-[18px] border border-border bg-white/50 p-4 text-sm text-muted">
                    No entries registered for this category.
                    {type === "integration"
                      ? " MCP connectors appear here once an admin registers and evaluates one."
                      : ""}
                  </p>
                ) : (
                  <ul className="grid gap-3 md:grid-cols-2">
                    {entries.map((entry) => (
                      <li
                        key={entry.id}
                        className="rounded-[20px] border border-border bg-white/55 p-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-foreground">{entry.name}</p>
                            <p className="font-mono text-[11px] break-all text-subtle">
                              {entry.id}
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            <Pill tone={entry.availability.available ? "good" : "warn"}>
                              {entry.availability.available ? "available" : "unavailable"}
                            </Pill>
                            <Pill>{entry.kind}</Pill>
                          </div>
                        </div>
                        <p className="mt-2 text-xs text-foreground/85">{entry.purpose}</p>
                        {!entry.availability.available && (
                          <p className="mt-1 text-xs text-muted">
                            {entry.availability.reason || "Not available."}
                          </p>
                        )}
                        <p className="mt-2 text-[11px] text-muted">
                          <span className="font-semibold">Hosting:</span>{" "}
                          {entry.hosting.requirement}
                          {entry.hosting.notes ? ` — ${entry.hosting.notes}` : ""}
                        </p>
                        <p className="text-[11px] text-muted">
                          <span className="font-semibold">Licensing:</span>{" "}
                          {entry.licensing.license}
                          {entry.licensing.requiresReview ? " (review required)" : ""}
                          {entry.licensing.notes ? ` — ${entry.licensing.notes}` : ""}
                        </p>
                        <p className="text-[11px] text-muted">
                          <span className="font-semibold">Pricing:</span> {entry.pricing.status}
                          {entry.pricing.unit ? ` (${entry.pricing.unit})` : ""}
                          {entry.pricing.notes ? ` — ${entry.pricing.notes}` : ""}
                          {entry.pricing.status === "configured" && entry.pricing.unit
                            ? ` — in $${entry.pricing.inputPerMillionUsd ?? "—"}/M, out $${entry.pricing.outputPerMillionUsd ?? "—"}/M`
                            : ""}
                        </p>
                        {typeof entry.metadata.role === "string" && (
                          <p className="text-[11px] text-muted">
                            <span className="font-semibold">Binding role:</span>{" "}
                            {entry.metadata.role}
                            {typeof entry.metadata.provider === "string"
                              ? ` · provider ${entry.metadata.provider}`
                              : ""}
                          </p>
                        )}
                        {entry.dependencies.length > 0 && (
                          <p className="mt-1 text-[11px] text-muted">
                            <span className="font-semibold">Dependencies:</span>{" "}
                            <span className="font-mono">{entry.dependencies.join(", ")}</span>
                          </p>
                        )}
                        {entry.alternatives.length > 0 && (
                          <p className="mt-1 text-[11px] text-muted">
                            <span className="font-semibold">Alternatives:</span>{" "}
                            <span className="font-mono">{entry.alternatives.join(", ")}</span>
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
