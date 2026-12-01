import type { Metadata } from "next";
import { FolderKanban } from "lucide-react";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

export const metadata: Metadata = { title: "Projects" };

export default async function ProjectsPage() {
  const viewer = await getViewerContext();
  let projects: { id: string; name: string; status: string; updated_at: string }[] = [];

  if (viewer.activeWorkspace) {
    const supabase = await createClient();
    const { data } = await supabase
      .from("projects")
      .select("id, name, status, updated_at")
      .eq("workspace_id", viewer.activeWorkspace.id)
      .order("updated_at", { ascending: false })
      .limit(50);
    projects = data ?? [];
  }

  return (
    <>
      <PageHeader title="Projects" description="Every project in your active workspace." />
      {projects.length === 0 ? (
        <EmptyState
          icon={FolderKanban}
          title="No projects yet"
          description="Projects you create in this workspace will appear here."
        />
      ) : (
        <Card>
          <ul className="divide-y divide-border">
            {projects.map((project) => (
              <li key={project.id} className="flex items-center justify-between gap-4 px-5 py-4">
                <span className="truncate font-medium">{project.name}</span>
                <Badge tone={project.status === "active" ? "orange" : "neutral"}>
                  {project.status}
                </Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
