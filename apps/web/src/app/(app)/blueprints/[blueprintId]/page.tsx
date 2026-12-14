import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button, buttonClassName } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { getBlueprintRecord } from "@/lib/production/blueprints";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import {
  approveBlueprintFormAction,
  archiveBlueprintFormAction,
  startFromBlueprintFormAction,
} from "../actions";

export const metadata: Metadata = { title: "Capability Blueprint" };
export const maxDuration = 60;

const STATUS_TONE: Record<string, string> = {
  planned: "border-warning/30 bg-warning/10 text-warning",
  approved: "border-success/25 bg-success/10 text-success",
  used: "border-success/25 bg-success/10 text-success",
  archived: "border-border bg-white/60 text-muted",
};
const STATUS_LABEL: Record<string, string> = {
  planned: "Awaiting approval",
  approved: "Approved",
  used: "Used in production",
  archived: "Archived",
};
const TYPE_ORDER = ["workflow", "engine", "tool", "skill", "model", "integration"] as const;
const TYPE_LABEL: Record<string, string> = {
  workflow: "Workflow",
  engine: "Internal engine",
  tool: "Tool",
  skill: "Skill",
  model: "Model",
  integration: "Integration",
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-[24px] p-5 glass">
      <h2 className="mb-3 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
        {title}
      </h2>
      {children}
    </section>
  );
}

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

function usd(value: number | null): string {
  return value === null ? "—" : `$${value.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`;
}

export default async function BlueprintDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ blueprintId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { blueprintId } = await params;
  const query = await searchParams;
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) notFound();
  const db = await createClient();
  const record = await getBlueprintRecord(db, workspace.id, blueprintId);
  if (!record) notFound();
  const blueprint = record.blueprint;
  const cost = blueprint.estimatedCost;
  const planningTokens = blueprint.director.usage.reduce(
    (sum, usage) => sum + (usage.input ?? 0) + (usage.output ?? 0),
    0,
  );
  const selectedByType = TYPE_ORDER.map((type) => ({
    type,
    items: blueprint.capabilities.filter((item) => item.type === type),
  })).filter((group) => group.items.length > 0);

  return (
    <>
      <div className="mb-4">
        <Link
          href="/blueprints"
          className={buttonClassName({ variant: "ghost", size: "sm", className: "-ml-3" })}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All blueprints
        </Link>
      </div>
      <PageHeader
        title={blueprint.title}
        description={blueprint.summary || blueprint.intent}
        actions={
          <>
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${STATUS_TONE[record.status] ?? ""}`}
            >
              {STATUS_LABEL[record.status] ?? record.status}
            </span>
            <span className="rounded-full border border-border bg-white/60 px-2.5 py-1 text-xs text-muted">
              {record.format.platform} · {record.format.aspectRatio} ·{" "}
              {record.format.durationSeconds}s
            </span>
          </>
        }
      />
      {query.error && <FormFeedback state={{ error: query.error }} className="mb-4" />}

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="flex flex-col gap-6">
          <Section title="Intent & direction">
            <p className="text-sm whitespace-pre-wrap text-foreground">{blueprint.intent}</p>
            <div className="mt-4 grid gap-2 text-xs text-muted sm:grid-cols-2">
              <p>
                <span className="font-semibold text-foreground/80">Visual mode:</span>{" "}
                {blueprint.creativeDirection.visualMode}
              </p>
              <p>
                <span className="font-semibold text-foreground/80">Motion profile:</span>{" "}
                {blueprint.creativeDirection.motionProfile}
              </p>
              <p>
                <span className="font-semibold text-foreground/80">Layout:</span>{" "}
                {blueprint.creativeDirection.layout}
              </p>
              <p>
                <span className="font-semibold text-foreground/80">Narration mode:</span>{" "}
                {blueprint.creativeDirection.narrationMode}
              </p>
              <p className="sm:col-span-2">
                <span className="font-semibold text-foreground/80">Style notes:</span>{" "}
                {blueprint.creativeDirection.styleNotes || "—"}
              </p>
            </div>
            <p className="mt-4 text-xs text-subtle">
              Planned {new Date(record.createdAt).toISOString().slice(0, 16).replace("T", " ")} UTC
              · AI Director {blueprint.director.model ?? "unknown model"}
              {blueprint.director.llm ? ` (${blueprint.director.llm})` : ""}
              {planningTokens > 0 ? ` · ${planningTokens} tokens planned` : ""}
              {blueprint.director.costUsd === null
                ? " · planning cost unpriced"
                : ` · planning cost ${usd(blueprint.director.costUsd)}`}
            </p>
          </Section>

          <Section title={`Selected capabilities (${blueprint.capabilities.length})`}>
            <div className="flex flex-col gap-4">
              {selectedByType.map((group) => (
                <div key={group.type}>
                  <h3 className="mb-2 text-[11px] font-bold tracking-[0.14em] text-subtle uppercase">
                    {TYPE_LABEL[group.type] ?? group.type} · {group.items.length}
                  </h3>
                  <ul className="flex flex-col gap-2">
                    {group.items.map((item) => (
                      <li
                        key={item.entryId}
                        className="rounded-[16px] border border-border bg-white/55 p-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-foreground">{item.name}</p>
                            <p className="font-mono text-[11px] text-subtle">{item.entryId}</p>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            <Pill tone="good">available</Pill>
                            <Pill>{item.source}</Pill>
                            <Pill>{item.hosting.requirement}</Pill>
                          </div>
                        </div>
                        <p className="mt-2 text-xs text-foreground/85">
                          <span className="font-semibold">Role:</span> {item.role}
                          {item.reason ? ` — ${item.reason}` : ""}
                        </p>
                        <p className="mt-1 text-[11px] text-muted">
                          Licensing: {item.licensing.license}
                          {item.licensing.requiresReview ? " (review required)" : ""} · Pricing:{" "}
                          {item.pricing.status}
                          {item.pricing.status === "configured" && item.pricing.unit
                            ? ` (${item.pricing.unit}; in $${item.pricing.inputPerMillionUsd ?? "—"}/M, out $${item.pricing.outputPerMillionUsd ?? "—"}/M)`
                            : ""}
                          {item.pricing.notes ? ` — ${item.pricing.notes}` : ""}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Section>

          <Section title={`Gaps & alternatives (${blueprint.missingRequirements.length})`}>
            {blueprint.missingRequirements.length === 0 ? (
              <p className="text-sm text-muted">
                No gaps: every capability this intent needs is available and selected.
              </p>
            ) : (
              <ul className="flex flex-col gap-3">
                {blueprint.missingRequirements.map((item) => (
                  <li
                    key={item.entryId}
                    className="rounded-[16px] border border-orange-500/25 bg-orange-500/[0.06] p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-foreground">{item.name}</p>
                        <p className="font-mono text-[11px] text-subtle">{item.entryId}</p>
                      </div>
                      <Pill tone="warn">unavailable</Pill>
                    </div>
                    <p className="mt-2 text-xs text-foreground/85">
                      <span className="font-semibold">Needed for:</span> {item.role || "—"}
                      {item.reason ? ` — ${item.reason}` : ""}
                    </p>
                    <p className="mt-1 text-xs text-muted">{item.unavailableReason}</p>
                    {item.alternatives.length > 0 ? (
                      <ul className="mt-2 flex flex-wrap gap-1.5">
                        {item.alternatives.map((alternative) => (
                          <li key={alternative.entryId}>
                            <Pill
                              tone={
                                alternative.selected
                                  ? "good"
                                  : alternative.available
                                    ? "info"
                                    : "neutral"
                              }
                            >
                              {alternative.selected
                                ? "selected alternative: "
                                : alternative.available
                                  ? "alternative: "
                                  : "unavailable alternative: "}
                              {alternative.name}
                            </Pill>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-xs text-muted">
                        No available alternative — this part of the intent cannot be produced yet.
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Workflow & stage plan">
            <p className="mb-3 text-sm text-foreground">
              <span className="font-semibold">Workflow:</span> {blueprint.workflow.name}{" "}
              <span className="font-mono text-xs text-subtle">({blueprint.workflow.entryId})</span>
            </p>
            <ol className="flex flex-col gap-2">
              {blueprint.stagePlan.map((stage, index) => (
                <li
                  key={stage.key}
                  className="rounded-[14px] border border-border bg-white/55 px-3 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-subtle">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span className="font-semibold text-foreground">{stage.title}</span>
                    <span className="font-mono text-subtle">
                      {stage.key} · {stage.type}
                    </span>
                    {stage.capability && <Pill>{stage.capability}</Pill>}
                    <Pill tone={stage.required ? "info" : "neutral"}>
                      {stage.required ? "required" : "optional"}
                    </Pill>
                  </div>
                  {stage.dependsOn.length > 0 && (
                    <p className="mt-1 text-[11px] text-muted">
                      depends on: {stage.dependsOn.join(", ")}
                    </p>
                  )}
                  {Object.keys(stage.input).length > 0 && (
                    <p className="mt-1 font-mono text-[11px] break-all text-muted">
                      input: {JSON.stringify(stage.input)}
                    </p>
                  )}
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs text-muted">
              These stages use the P0 production orchestrator stage vocabulary and stage
              capabilities. Creating a production from this blueprint re-checks live availability,
              honors this stage plan, the selected skills/models and the creative direction, then
              autopilot runs it.
            </p>
          </Section>

          <Section title="Model bindings">
            {blueprint.models.length === 0 ? (
              <p className="text-sm text-muted">
                No model bindings (no provider-backed capability selected).
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {blueprint.models.map((binding) => (
                  <li
                    key={binding.role}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-border bg-white/55 px-3 py-2 text-xs"
                  >
                    <span>
                      <span className="font-semibold text-foreground">{binding.role}</span> ·{" "}
                      {binding.provider} · <span className="font-mono">{binding.model}</span>
                    </span>
                    <span className="text-muted">
                      {binding.connectionId
                        ? `connection ${binding.connectionId}`
                        : "no connection id"}{" "}
                      · <span className="font-mono">{binding.entryId}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Estimated cost">
            <div className="flex flex-wrap items-center gap-2">
              {cost.totalUsd === null ? (
                <Pill tone="warn">Total not estimable — {cost.unpricedCount} unpriced line(s)</Pill>
              ) : (
                <Pill tone="good">Estimated total {usd(cost.totalUsd)}</Pill>
              )}
              {cost.knownSubtotalUsd > 0 && (
                <Pill>Known subtotal {usd(cost.knownSubtotalUsd)}</Pill>
              )}
              <Pill>{cost.fullyPriced ? "all lines priced" : "no fabricated prices"}</Pill>
            </div>
            {cost.lines.length > 0 && (
              <ul className="mt-3 flex flex-col gap-2">
                {cost.lines.map((line) => (
                  <li
                    key={`${line.role}-${line.entryId}`}
                    className="rounded-[14px] border border-border bg-white/55 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <span className="font-semibold text-foreground">{line.role}</span>
                        {line.provider ? ` · ${line.provider} · ${line.model}` : ""}
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Pill tone={line.estimatedUsd === null ? "warn" : "good"}>
                          {line.status}
                        </Pill>
                        <span className="font-mono">{usd(line.estimatedUsd)}</span>
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-muted">
                      {line.quantity !== null
                        ? `${line.quantity} ${line.unit ?? ""}`
                        : "quantity unknown"}{" "}
                      — {line.quantityBasis}
                    </p>
                    {line.notes && <p className="mt-0.5 text-[11px] text-subtle">{line.notes}</p>}
                  </li>
                ))}
              </ul>
            )}
            <ul className="mt-3 list-disc pl-5 text-[11px] text-muted">
              {cost.assumptions.map((assumption) => (
                <li key={assumption}>{assumption}</li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-subtle">
              Prices come only from configured API Hub pricing rows. With no pricing configured,
              totals stay unknown instead of inventing estimates.
            </p>
          </Section>

          {(blueprint.unsupportedRequests.length > 0 ||
            blueprint.notes.length > 0 ||
            blueprint.assumptions.length > 0) && (
            <Section title="Planner notes">
              {blueprint.unsupportedRequests.length > 0 && (
                <div className="mb-3">
                  <p className="mb-1 text-xs font-semibold text-foreground/80">
                    Requests for unknown capability ids (not selected):
                  </p>
                  <ul className="list-disc pl-5 text-xs text-muted">
                    {blueprint.unsupportedRequests.map((item) => (
                      <li key={`${item.entryId}-${item.role}`}>
                        <span className="font-mono">{item.entryId}</span> — {item.role || "no role"}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {blueprint.notes.length > 0 && (
                <ul className="list-disc pl-5 text-xs text-muted">
                  {blueprint.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
              {blueprint.assumptions.length > 0 && (
                <ul className="mt-2 list-disc pl-5 text-xs text-subtle">
                  {blueprint.assumptions.map((assumption) => (
                    <li key={assumption}>{assumption}</li>
                  ))}
                </ul>
              )}
            </Section>
          )}
        </div>

        <aside className="flex h-fit flex-col gap-4 lg:sticky lg:top-4">
          <div className="rounded-[24px] p-5 glass">
            <h2 className="mb-3 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              Actions
            </h2>
            {record.status === "planned" && (
              <>
                <form action={approveBlueprintFormAction} className="mb-3">
                  <input type="hidden" name="blueprintId" value={record.id} />
                  <Button type="submit" className="w-full">
                    Approve blueprint
                  </Button>
                </form>
                <p className="mb-3 text-xs text-muted">
                  Review the selected capabilities, gaps and stage plan below. Approving the
                  blueprint is required before a production can be created from it.
                </p>
              </>
            )}
            {record.status === "archived" && (
              <p className="text-sm text-muted">
                This blueprint is archived. Re-plan it to create a production.
              </p>
            )}
            {(record.status === "approved" || record.status === "used") && (
              <form action={startFromBlueprintFormAction} className="mb-3">
                <input type="hidden" name="blueprintId" value={record.id} />
                <fieldset className="mb-3 flex flex-col gap-2 rounded-[16px] border border-border bg-white/55 p-3">
                  <legend className="px-1 text-[10px] font-bold tracking-[0.14em] text-subtle uppercase">
                    Budget (optional)
                  </legend>
                  <label className="text-[11px] text-muted">
                    Max cost USD
                    <input
                      name="maxCostUsd"
                      type="number"
                      min={0}
                      step="0.01"
                      placeholder="Unlimited"
                      className="mt-1 w-full rounded-[12px] px-3 py-2 text-xs text-foreground neo-field"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[11px] text-muted">
                      Max tokens
                      <input
                        name="maxTokens"
                        type="number"
                        min={0}
                        step={1}
                        placeholder="Unlimited"
                        className="mt-1 w-full rounded-[12px] px-3 py-2 text-xs text-foreground neo-field"
                      />
                    </label>
                    <label className="text-[11px] text-muted">
                      Max images
                      <input
                        name="maxImages"
                        type="number"
                        min={0}
                        step={1}
                        placeholder="Unlimited"
                        className="mt-1 w-full rounded-[12px] px-3 py-2 text-xs text-foreground neo-field"
                      />
                    </label>
                  </div>
                  <label className="text-[11px] text-muted">
                    Max narration characters
                    <input
                      name="maxNarrationCharacters"
                      type="number"
                      min={0}
                      step={1}
                      placeholder="Unlimited"
                      className="mt-1 w-full rounded-[12px] px-3 py-2 text-xs text-foreground neo-field"
                    />
                  </label>
                  <label className="text-[11px] text-muted">
                    Duration tolerance in seconds (optional; default max(2s, 10%) of target)
                    <input
                      name="durationToleranceSeconds"
                      type="number"
                      min={0}
                      max={120}
                      step="0.5"
                      placeholder="Default: max(2s, 10%)"
                      className="mt-1 w-full rounded-[12px] px-3 py-2 text-xs text-foreground neo-field"
                    />
                  </label>
                  <label className="flex items-start gap-2 text-[11px] text-muted">
                    <input
                      type="checkbox"
                      name="allowUnknownCosts"
                      className="mt-0.5 h-3.5 w-3.5 accent-orange-500"
                    />
                    Allow unknown provider costs under a cost cap (off: stop before unpriced
                    providers)
                  </label>
                </fieldset>
                <Button type="submit" className="w-full">
                  Create production from blueprint
                </Button>
              </form>
            )}
            {record.productionRunId && (
              <Link
                href={`/productions/${record.productionRunId}`}
                className={buttonClassName({
                  variant: "secondary",
                  size: "sm",
                  className: "mb-3 w-full",
                })}
              >
                Open production run
              </Link>
            )}
            {record.status !== "archived" && (
              <form action={archiveBlueprintFormAction}>
                <input type="hidden" name="blueprintId" value={record.id} />
                <Button type="submit" variant="ghost" size="sm" className="w-full">
                  Archive blueprint
                </Button>
              </form>
            )}
            <p className="mt-3 text-[11px] text-muted">
              Creating a production uses the AI Director to write the storyboard with this the
              selected skills of this blueprint, models and creative direction. Availability is
              re-checked first; if something changed the blueprint is refused and you can re-plan
              it.
            </p>
          </div>
          <div className="rounded-[24px] p-5 glass">
            <h2 className="mb-3 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
              Workflow entry
            </h2>
            <p className="text-sm font-semibold text-foreground">{blueprint.workflow.name}</p>
            <p className="mt-1 text-xs text-muted">
              Executable workflow selected from the capability catalogue; the stage plan below is
              derived from the selected capabilities.
            </p>
            <p className="mt-2 font-mono text-[11px] text-subtle">{blueprint.workflow.entryId}</p>
          </div>
        </aside>
      </div>
    </>
  );
}
