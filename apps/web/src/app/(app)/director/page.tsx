import { hasRoleAtLeast } from "@imagineer/shared";
import { ChevronRight, Sparkles } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getDirectorSettings, listModelOptions, listSessions } from "@/lib/director/service";
import { formatRelativeTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listProjects } from "@/lib/video/service";
import { ModelSettings } from "./_components/model-settings";
import { NewSessionButton } from "./_components/new-session";

export const metadata: Metadata = { title: "AI Director" };

const STATUS_TONE = { draft: "neutral", approved: "success", archived: "neutral" } as const;

export default async function DirectorPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) {
    return (
      <>
        <PageHeader
          title="AI Director"
          description="Turn an idea into an editable video composition."
        />
        <EmptyState
          icon={Sparkles}
          title="No workspace available"
          description="Sign in with Supabase configured to use the Director."
        />
      </>
    );
  }
  const db = await createClient();
  const [sessions, projects, options, settings] = await Promise.all([
    listSessions(db, workspace.id),
    listProjects(db, workspace.id),
    listModelOptions(db, workspace.id),
    getDirectorSettings(db, workspace.id),
  ]);
  const canEdit = hasRoleAtLeast(workspace.role, "member");

  return (
    <>
      <PageHeader
        title="AI Director"
        description="From idea to concepts, hooks and a scene-by-scene storyboard — compiled into an editable composition. Nothing renders until you approve and choose to render."
        actions={
          canEdit ? (
            <NewSessionButton projects={projects.map((p) => ({ id: p.id, name: p.name }))} />
          ) : undefined
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="min-w-0 lg:col-span-2" aria-label="Sessions">
          {sessions.length === 0 ? (
            <EmptyState
              icon={Sparkles}
              title="No video ideas yet"
              description="Start with a sentence or two about the video you want."
              action={
                canEdit ? (
                  <NewSessionButton projects={projects.map((p) => ({ id: p.id, name: p.name }))} />
                ) : undefined
              }
            />
          ) : (
            <Card>
              <ul className="divide-y divide-border">
                {sessions.map((s) => (
                  <li key={s.id}>
                    <Link
                      href={`/director/${s.id}`}
                      className="group flex items-center justify-between gap-4 px-5 py-4 hover:bg-surface-raised"
                    >
                      <span className="min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="truncate font-medium">{s.title}</span>
                          <Badge tone={STATUS_TONE[s.status]}>{s.status}</Badge>
                        </span>
                        <span className="block truncate text-xs text-subtle">
                          {s.projectName ?? "Project"} · updated{" "}
                          {formatRelativeTime(s.updatedAt).toLowerCase()}
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-subtle" aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </section>
        <aside className="min-w-0">
          <Card>
            <CardHeader>
              <CardTitle>Models</CardTitle>
              <CardDescription>Language models come from the API Hub.</CardDescription>
            </CardHeader>
            <CardContent>
              <ModelSettings
                options={options}
                chain={settings.modelChain}
                temperature={settings.temperature}
                canEdit={hasRoleAtLeast(workspace.role, "admin")}
              />
            </CardContent>
          </Card>
        </aside>
      </div>
    </>
  );
}
