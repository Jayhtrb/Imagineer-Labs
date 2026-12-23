import type { Metadata } from "next";
import Link from "next/link";
import { Workflow } from "lucide-react";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { buttonClassName } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { listChannelProfiles } from "@/lib/production/profiles";
import { listProductionRuns } from "@/lib/production/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { NewProductionForm, type ProfileOption } from "./_components/new-production-form";

export const metadata: Metadata = { title: "Productions" };
export const maxDuration = 60;

const STATUS_TONE: Record<string, string> = {
  planning: "border-orange-500/25 bg-orange-500/12 text-orange-700",
  running: "border-orange-500/25 bg-orange-500/12 text-orange-700",
  awaiting_review: "border-success/25 bg-success/10 text-success",
  failed: "border-danger/25 bg-danger/10 text-danger",
  canceled: "border-border bg-white/60 text-muted",
};

const STATUS_LABEL: Record<string, string> = {
  planning: "Planning",
  running: "Running",
  awaiting_review: "Awaiting review",
  failed: "Failed",
  canceled: "Canceled",
};

function fmtDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "—"
    : `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export default async function ProductionsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  const params = await searchParams;
  let runs: Awaited<ReturnType<typeof listProductionRuns>> = [];
  let options: ProfileOption[] = [];
  if (workspace) {
    const db = await createClient();
    const [allRuns, profiles] = await Promise.all([
      listProductionRuns(db, workspace.id),
      listChannelProfiles(db, workspace.id),
    ]);
    runs = allRuns;
    const approvedBySlug = new Map<string, (typeof profiles)[number]>();
    for (const profile of profiles) {
      if (profile.status === "approved" && !approvedBySlug.has(profile.slug)) {
        approvedBySlug.set(profile.slug, profile);
      }
    }
    options = [...approvedBySlug.values()]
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
        title="Productions"
        description="Give Imagineer a topic, brief and channel profile. The AI Director plans the production, the orchestrator runs the stages, and the finished package waits for your review."
        actions={
          <Link href="/channels" className={buttonClassName({ variant: "secondary", size: "sm" })}>
            Channel profiles
          </Link>
        }
      />

      {params.error && <FormFeedback state={{ error: params.error }} className="mb-4" />}

      <div className="grid gap-6 lg:grid-cols-[1fr_420px]">
        <section className="flex flex-col gap-3">
          <h2 className="text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
            Recent productions
          </h2>
          {runs.length === 0 ? (
            <EmptyState
              icon={Workflow}
              title="No productions yet"
              description="Start one on the right with a topic and an approved channel profile. Autopilot handles the rest and leaves the result awaiting your review."
            />
          ) : (
            <ul className="flex flex-col gap-3">
              {runs.map((run) => (
                <li key={run.id}>
                  <Link
                    href={`/productions/${run.id}`}
                    className="block rounded-[24px] p-5 glass transition-shadow hover:shadow-[0_18px_36px_-24px_rgba(60,65,90,0.5)]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-foreground">{run.title}</p>
                        <p className="mt-1 line-clamp-2 text-xs text-muted">{run.topic}</p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE[run.status] ?? ""}`}
                      >
                        {STATUS_LABEL[run.status] ?? run.status}
                      </span>
                    </div>
                    <div className="mt-4 h-2 overflow-hidden rounded-full bg-white/60 shadow-[inset_0_2px_4px_rgba(120,125,140,0.25)]">
                      <div
                        className="h-full rounded-full bg-[linear-gradient(135deg,#ff9a3d,#ff2f45)]"
                        style={{ width: `${Math.round(run.progress * 100)}%` }}
                      />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                      <span>
                        {run.plan ? `${run.plan.stages.length} stages` : "Planning"} ·{" "}
                        {run.brief.durationSeconds}s · {run.brief.platform}
                      </span>
                      <span>{fmtDate(run.createdAt)}</span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="h-fit rounded-[24px] p-6 glass">
          <h2 className="mb-4 text-[11px] font-bold tracking-[0.16em] text-subtle uppercase">
            New production
          </h2>
          <NewProductionForm profiles={options} />
        </aside>
      </div>
    </>
  );
}
