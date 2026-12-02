import { hasRoleAtLeast } from "@imagineer/shared";
import type { Metadata } from "next";
import { Images } from "lucide-react";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { listProjects } from "@/lib/video/service";
import { listLibrary } from "@/lib/visual-assets/studio";
import { LibraryBrowser } from "./_components/library-browser";

export const metadata: Metadata = { title: "Assets" };

export default async function AssetsPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) notFound();
  const db = await createClient();
  const [items, projects] = await Promise.all([
    listLibrary(db, workspace.id),
    listProjects(db, workspace.id),
  ]);
  const canEdit = hasRoleAtLeast(workspace.role, "member");

  return (
    <>
      <PageHeader
        title="Assets"
        description="Generated and uploaded images in this workspace. Every file is privately stored, integrity-verified and only usable in a scene once approved."
      />
      {items.length === 0 && !canEdit ? (
        <EmptyState
          icon={Images}
          title="Your library is empty"
          description="Generate scene visuals from a project's Visual Asset Studio, or upload your own images."
        />
      ) : (
        <LibraryBrowser
          items={items}
          projects={projects.map((p) => ({ id: p.id, name: p.name }))}
          canEdit={canEdit}
        />
      )}
    </>
  );
}
