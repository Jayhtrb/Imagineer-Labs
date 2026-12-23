import type { Metadata } from "next";
import Link from "next/link";
import { Layers } from "lucide-react";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { buttonClassName } from "@/components/ui/button";
import { listBlueprints } from "@/lib/production/blueprints";
import { listChannelProfiles } from "@/lib/production/profiles";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { BlueprintForm, type ProfileOption } from "./_components/blueprint-form";

export const metadata: Metadata = { title: "Capability Blueprints" };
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

function fmtDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "—"
    : `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export default async function BlueprintsPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  let blueprints: Awaited<ReturnType<typeof listBlueprints>> = [];
  let profiles: ProfileOption[] = [];
  if (workspace) {
    const db = await createClient();
    const [records, allProfiles] = await Promise.all([
      listBlueprints(db, workspace.id),
      listChannelProfiles(db, workspace.id),
    ]);
    blueprints = records;
    const approvedBySlug = new Map<string, (typeof allProfiles)[number]>();
    for (const profile of allProfiles) {
      if (profile.status === "approved" && !approvedBySlug.has(profile.slug)) {
        approvedBySlug.set(profile.slug, profile);
      }
    }
    profiles = [...approvedBySlug.values()]
      .map((profile) => ({
        id: profile.id,
        name: profile.name,
        version: profile.version,
        slug: profile.slug,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  return (
    <>
      <PageHeader
        title="Capability Blueprints"
        description="Intent → capability intelligence. Describe what you want to make; the AI Director analyses the actual production requirements and plans the capabilities, skills, models, workflow and gaps before any production starts. Blueprints are persisted and can be turned into a production."
        actions={
          <>
            <Link
              href="/capabilities"
              className={buttonClassName({ variant: "secondary", size: "sm" })}
            >
              Capability catalogue
            </Link>
            <Link href="/productions" className={buttonClassName({ variant: "ghost", size: "sm" })}>
              Productions
            </Link>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[1fr_440px]">
        <section className="flex flex-col gap-3">
          <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
            Blueprints
          </h2>
          {blueprints.length === 0 ? (
            <EmptyState
              icon={Layers}
              title="No capability blueprints yet"
              description="Describe a creative intent on the right. The AI Director will select the capabilities, skills and models it genuinely needs, identify gaps with alternatives, estimate cost from configured prices, and produce a validated workflow you can turn into a production."
            />
          ) : (
            <ul className="flex flex-col gap-3">
              {blueprints.map((record) => {
                const blueprint = record.blueprint;
                const toolCount = blueprint.capabilities.filter(
                  (item) =>
                    item.type === "engine" || item.type === "tool" || item.type === "workflow",
                ).length;
                return (
                  <li key={record.id}>
                    <Link
                      href={`/blueprints/${record.id}`}
                      className="block rounded-[24px] p-5 glass transition-shadow hover:shadow-[0_18px_36px_-24px_rgba(60,65,90,0.5)]"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-foreground">
                            {blueprint.title}
                          </p>
                          <p className="mt-1 line-clamp-2 text-xs text-muted">{blueprint.intent}</p>
                        </div>
                        <span
                          className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE[record.status] ?? ""}`}
                        >
                          {STATUS_LABEL[record.status] ?? record.status}
                        </span>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-1.5 text-[11px] text-muted">
                        <span className="rounded-full border border-border bg-white/60 px-2 py-0.5">
                          {blueprint.stagePlan.length} stages · {toolCount} tools/engines
                        </span>
                        {blueprint.missingRequirements.length > 0 && (
                          <span className="rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-warning">
                            {blueprint.missingRequirements.length} gap
                            {blueprint.missingRequirements.length === 1 ? "" : "s"} identified
                          </span>
                        )}
                        <span className="rounded-full border border-border bg-white/60 px-2 py-0.5">
                          {blueprint.estimatedCost.totalUsd === null
                            ? `Cost not fully estimable (${blueprint.estimatedCost.unpricedCount} unpriced)`
                            : `Estimated $${blueprint.estimatedCost.totalUsd.toFixed(4)}`}
                        </span>
                        <span className="rounded-full border border-border bg-white/60 px-2 py-0.5">
                          {blueprint.creativeDirection.visualMode} ·{" "}
                          {blueprint.creativeDirection.motionProfile} ·{" "}
                          {blueprint.creativeDirection.layout}
                        </span>
                      </div>
                      <p className="mt-3 text-[11px] text-subtle">
                        {record.status === "used" && record.productionRunId
                          ? "Used in a production · "
                          : ""}
                        {fmtDate(record.createdAt)}
                      </p>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="rounded-[24px] p-5 glass">
          <h2 className="mb-4 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
            New blueprint
          </h2>
          {workspace ? (
            <BlueprintForm profiles={profiles} />
          ) : (
            <p className="text-sm text-muted">Sign in to a workspace to plan blueprints.</p>
          )}
        </section>
      </div>
    </>
  );
}
