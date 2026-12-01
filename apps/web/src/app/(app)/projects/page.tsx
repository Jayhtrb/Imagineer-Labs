import { hasRoleAtLeast } from "@imagineer/shared";
import { ChevronRight, FolderKanban } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { formatRelativeTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listProjects } from "@/lib/video/service";
import { NewProjectButton } from "./_components/new-project-form";

export const metadata: Metadata = { title: "Projects" };

export default async function ProjectsPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  const projects = workspace ? await listProjects(await createClient(), workspace.id) : [];
  const canCreate = workspace ? hasRoleAtLeast(workspace.role, "member") : false;

  return (
    <>
      <PageHeader
        title="Projects"
        description="Every project in your active workspace. Projects hold your video compositions."
        actions={canCreate ? <NewProjectButton /> : undefined}
      />
      {projects.length === 0 ? (
        <EmptyState
          icon={FolderKanban}
          title="No projects yet"
          description={
            canCreate
              ? "Create a project, then add a composition from the demo template."
              : "Projects created in this workspace will appear here."
          }
          action={canCreate ? <NewProjectButton /> : undefined}
        />
      ) : (
        <Card>
          <ul className="divide-y divide-border">
            {projects.map((project) => (
              <li key={project.id}>
                <Link
                  href={`/projects/${project.id}`}
                  className="group flex items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-surface-raised"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{project.name}</span>
                    <span className="block truncate text-xs text-subtle">
                      {project.compositionCount} composition
                      {project.compositionCount === 1 ? "" : "s"} · updated{" "}
                      {formatRelativeTime(project.updatedAt).toLowerCase()}
                    </span>
                  </span>
                  <ChevronRight
                    className="h-4 w-4 shrink-0 text-subtle transition-transform group-hover:translate-x-0.5"
                    aria-hidden="true"
                  />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
