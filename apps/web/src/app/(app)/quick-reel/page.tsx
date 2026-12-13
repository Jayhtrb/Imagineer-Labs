import { hasRoleAtLeast } from "@imagineer/shared";
import { Sparkles } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatRelativeTime } from "@/lib/format";
import { listConnectors } from "@/lib/connectors/service";
import { listQuickReels } from "@/lib/quick-reel/service";
import { listSkills } from "@/lib/skills/service";
import { listVoiceConnections, listVoices } from "@/lib/voice/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { QuickReelRunner } from "./_components/quick-reel-runner";

export const metadata: Metadata = { title: "Quick Reel" };
// Each orchestration step is a separate request; allow image/voice calls room.
export const maxDuration = 60;

const STATUS_TONE = {
  draft: "neutral",
  concepts: "purple",
  storyboard: "purple",
  narration: "orange",
  images: "orange",
  connector: "purple",
  rendering: "orange",
  ready: "success",
  failed: "warning",
} as const;

const STATUS_LABEL = {
  draft: "Draft",
  concepts: "Writing",
  storyboard: "Storyboard",
  narration: "Voiceover",
  images: "Visuals",
  connector: "Connector visuals",
  rendering: "Rendering",
  ready: "Ready",
  failed: "Failed",
} as const;

export default async function QuickReelPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) {
    return (
      <>
        <PageHeader title="Quick Reel" description="One click from idea to MP4." />
        <EmptyState
          icon={Sparkles}
          title="No workspace available"
          description="Sign in with Supabase configured to build a reel."
        />
      </>
    );
  }
  const db = await createClient();
  const [reels, skills, connections, connectors] = await Promise.all([
    listQuickReels(db, workspace.id),
    listSkills(db, workspace.id),
    listVoiceConnections(db, workspace.id),
    listConnectors(db, workspace.id),
  ]);
  const canEdit = hasRoleAtLeast(workspace.role, "member");
  const canUseConnectors = hasRoleAtLeast(workspace.role, "admin");
  const connectorOptions = canUseConnectors
    ? connectors
        .filter((connector) => connector.enabled && connector.tools.length > 0)
        .flatMap((connector) =>
          connector.tools.map((tool) => ({
            value: `${connector.id}|${tool.name}`,
            label: `${connector.name} · ${tool.name}`,
          })),
        )
    : [];

  // Narrator voices from the preferred (ElevenLabs) connection, when reachable.
  const preferred =
    connections.find((c) => c.connectionProvider === "elevenlabs" && c.status === "healthy") ??
    connections.find((c) => c.status === "healthy") ??
    connections[0];
  let voices: { value: string; label: string }[] = [];
  if (preferred) {
    try {
      const list = await listVoices(db, preferred.id);
      voices = list.slice(0, 100).map((v) => ({
        value: `${preferred.id}|${v.id}|${v.name}|${preferred.defaultModelId ?? ""}`,
        label: v.name,
      }));
    } catch {
      voices = [];
    }
  }
  const skillOptions = skills.map((s) => ({ id: s.id, name: s.name, kind: s.kind }));

  return (
    <>
      <PageHeader
        title="Quick Reel"
        description="Give it an idea. It writes the script, storyboard, scene visuals and voiceover, then renders an MP4 — one step."
      />

      {canEdit ? (
        <QuickReelRunner voices={voices} skills={skillOptions} connectors={connectorOptions} />
      ) : (
        <p className="rounded-lg border border-border px-4 py-3 text-sm text-subtle">
          Viewers can watch reels but not create them. Ask an admin for member access.
        </p>
      )}

      <section className="mt-8" aria-label="Recent quick reels">
        <h2 className="mb-3 text-sm font-semibold text-muted">Recent reels</h2>
        {reels.length === 0 ? (
          <EmptyState
            icon={Sparkles}
            title="No reels yet"
            description="Create one above — it runs end to end automatically."
          />
        ) : (
          <Card>
            <ul className="divide-y divide-border">
              {reels.map((r) => (
                <li key={r.id}>
                  <Link
                    href={
                      r.projectId && r.compositionId
                        ? `/projects/${r.projectId}/compositions/${r.compositionId}`
                        : "/renders"
                    }
                    className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-surface-raised"
                  >
                    <span className="min-w-0">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-medium">{r.title}</span>
                        <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                      </span>
                      <span className="block truncate text-xs text-subtle">
                        {r.platform} · {r.durationSeconds}s · {formatRelativeTime(r.createdAt)}
                      </span>
                    </span>
                    <span className="text-xs text-subtle">
                      {Math.round((r.progress ?? 0) * 100)}%
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>
    </>
  );
}
