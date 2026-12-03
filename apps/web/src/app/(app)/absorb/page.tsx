import { hasRoleAtLeast } from "@imagineer/shared";
import { BrainCircuit } from "lucide-react";
import type { Metadata } from "next";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { listReferenceVideos } from "@/lib/analyzer/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { AbsorbButton } from "./_components/absorb-button";
import { AbsorbUpload } from "./_components/absorb-upload";

export const metadata: Metadata = { title: "Absorb skill" };
// The creative analysis runs an LLM call; allow it room.
export const maxDuration = 60;

const STATUS_TONE = {
  uploaded: "neutral",
  probing: "orange",
  probed: "purple",
  analyzed: "success",
  failed: "warning",
} as const;

const STATUS_LABEL = {
  uploaded: "Uploaded",
  probing: "Analyzing structure",
  probed: "Ready to learn",
  analyzed: "Learned",
  failed: "Failed",
} as const;

export default async function AbsorbPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) {
    return (
      <>
        <PageHeader title="Absorb a skill" description="Learn a skill from a reference video." />
        <EmptyState
          icon={BrainCircuit}
          title="No workspace available"
          description="Sign in with Supabase configured to absorb skills."
        />
      </>
    );
  }
  const db = await createClient();
  const videos = await listReferenceVideos(db, workspace.id);
  const canEdit = hasRoleAtLeast(workspace.role, "member");

  return (
    <>
      <PageHeader
        title="Absorb a skill"
        description="Upload a reference video. The AI measures its structure (pacing, scenes, transitions, narration, visuals) and turns what it learns into a reusable skill for future reels."
      />

      {canEdit && (
        <Card>
          <CardHeader>
            <CardTitle>Upload a reference video</CardTitle>
            <CardDescription>
              The render worker probes it first, then the model turns the analysis into a skill you
              can pick in Quick Reel.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AbsorbUpload />
          </CardContent>
        </Card>
      )}

      <section className="mt-8" aria-label="Reference videos">
        <h2 className="mb-3 text-sm font-semibold text-muted">Reference videos</h2>
        {videos.length === 0 ? (
          <EmptyState
            icon={BrainCircuit}
            title="No reference videos yet"
            description="Upload one above to learn its style."
          />
        ) : (
          <Card>
            <ul className="divide-y divide-border">
              {videos.map((v) => {
                const ready = v.status === "probed" || v.status === "analyzed";
                return (
                  <li key={v.id} className="flex items-center justify-between gap-4 px-5 py-4">
                    <span className="min-w-0">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-medium">{v.name}</span>
                        <Badge tone={STATUS_TONE[v.status] ?? "neutral"}>
                          {STATUS_LABEL[v.status] ?? v.status}
                        </Badge>
                      </span>
                      <span className="block truncate text-xs text-subtle">
                        {v.durationSeconds ? `${Math.round(v.durationSeconds)}s · ` : ""}
                        {v.projectName ?? "Workspace"}
                      </span>
                    </span>
                    {canEdit && <AbsorbButton videoId={v.id} disabled={!ready} />}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </section>
    </>
  );
}
