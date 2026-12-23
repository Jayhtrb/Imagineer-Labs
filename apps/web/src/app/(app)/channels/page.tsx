import type { Metadata } from "next";
import Link from "next/link";
import { Plus, Tv } from "lucide-react";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClassName } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { listChannelProfiles } from "@/lib/production/profiles";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { approveChannelProfileAction, deleteDraftChannelProfileAction } from "./actions";

export const metadata: Metadata = { title: "Channels" };
export const maxDuration = 60;

const COLOR =
  /^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)|transparent)$/;

function fmtDateTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "—"
    : `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export default async function ChannelsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  const params = await searchParams;
  let profiles: Awaited<ReturnType<typeof listChannelProfiles>> = [];
  if (workspace) {
    const db = await createClient();
    profiles = await listChannelProfiles(db, workspace.id);
  }
  const groups = new Map<string, typeof profiles>();
  for (const profile of profiles) {
    const group = groups.get(profile.slug) ?? [];
    group.push(profile);
    groups.set(profile.slug, group);
  }

  return (
    <>
      <PageHeader
        title="Channels"
        description="Reusable channel identities: audience, tone, language, visual style, narration preferences and production rules. Approved profiles are immutable — edits create a new draft version that must be approved before use."
        actions={
          <Link href="/channels/new" className={buttonClassName({ size: "sm" })}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New channel profile
          </Link>
        }
      />

      {params.error && <FormFeedback state={{ error: params.error }} className="mb-4" />}

      {profiles.length === 0 ? (
        <EmptyState
          icon={Tv}
          title="No channel profiles yet"
          description="Create a channel profile once, then reuse it for every production. The AI Director reads it when planning the script, visuals and narration."
          action={
            <Link href="/channels/new" className={buttonClassName({ size: "sm" })}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              New channel profile
            </Link>
          }
        />
      ) : (
        <div className="flex flex-col gap-5">
          {[...groups.entries()].map(([slug, versions]) => {
            const active = versions.find((profile) => profile.status === "approved");
            const latest = versions[0];
            return (
              <section key={slug} className="rounded-[24px] p-6 glass">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-extrabold tracking-tight text-foreground">
                      {latest?.name ?? slug}
                    </h2>
                    <p className="mt-1 text-xs text-muted">
                      <span className="font-mono">{slug}</span> · {versions.length} version
                      {versions.length === 1 ? "" : "s"}
                      {active
                        ? ` · active approved version v${active.version}`
                        : " · no approved version yet"}
                    </p>
                  </div>
                  <Link
                    href={`/channels/new?from=${(active ?? latest)?.id ?? ""}`}
                    className={buttonClassName({ variant: "secondary", size: "sm" })}
                  >
                    New draft version
                  </Link>
                </div>

                <ul className="mt-4 flex flex-col gap-3">
                  {versions.map((profile) => {
                    const isActive = active?.id === profile.id;
                    return (
                      <li
                        key={profile.id}
                        className={`rounded-[18px] border p-4 ${
                          isActive
                            ? "border-success/30 bg-success/[0.04]"
                            : "border-white/70 bg-white/40"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-foreground">
                            v{profile.version}
                            <Badge tone={profile.status === "approved" ? "success" : "warning"}>
                              {profile.status === "approved" ? "Approved" : "Draft"}
                            </Badge>
                            {isActive && <Badge tone="orange">Active</Badge>}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            {profile.status === "draft" ? (
                              <>
                                <Link
                                  href={`/channels/${profile.id}/edit`}
                                  className={buttonClassName({ variant: "secondary", size: "sm" })}
                                >
                                  Edit draft
                                </Link>
                                <form action={approveChannelProfileAction}>
                                  <input type="hidden" name="profileId" value={profile.id} />
                                  <Button type="submit" size="sm">
                                    Approve
                                  </Button>
                                </form>
                                <form action={deleteDraftChannelProfileAction}>
                                  <input type="hidden" name="profileId" value={profile.id} />
                                  <Button type="submit" size="sm" variant="danger">
                                    Delete draft
                                  </Button>
                                </form>
                              </>
                            ) : (
                              <Link
                                href={`/channels/new?from=${profile.id}`}
                                className={buttonClassName({ variant: "secondary", size: "sm" })}
                              >
                                New version from this
                              </Link>
                            )}
                          </div>
                        </div>

                        <p className="mt-2 text-xs text-muted">
                          {profile.content.identity || "No identity notes."}
                        </p>
                        <p className="mt-1 text-xs text-muted">
                          Audience: {profile.content.audience || "—"} · Tone:{" "}
                          {profile.content.tone || "—"} · Language: {profile.content.language} ·{" "}
                          {profile.content.defaultPlatform} / {profile.content.aspectRatio} /{" "}
                          {profile.content.defaultDurationSeconds}s
                        </p>
                        {profile.content.visualStyle.palette.length > 0 && (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {profile.content.visualStyle.palette.map((color) => (
                              <span
                                key={color}
                                className="inline-flex items-center gap-1.5 rounded-full border border-white/70 bg-white/60 px-2 py-0.5 text-[10px] text-muted"
                              >
                                <span
                                  className="inline-block h-2.5 w-2.5 rounded-full border border-black/10"
                                  style={COLOR.test(color) ? { background: color } : undefined}
                                />
                                {color}
                              </span>
                            ))}
                          </div>
                        )}
                        {profile.content.visualStyle.notes && (
                          <p className="mt-2 text-xs text-muted">
                            Visual style: {profile.content.visualStyle.notes}
                          </p>
                        )}
                        <p className="mt-1 text-xs text-muted">
                          Narration: {profile.content.narration.enabled ? "enabled" : "off"}
                          {profile.content.narration.voiceName
                            ? ` · voice ${profile.content.narration.voiceName}`
                            : profile.content.narration.voiceId
                              ? ` · voice ${profile.content.narration.voiceId}`
                              : ""}{" "}
                          · pace {profile.content.narration.pace}
                        </p>
                        {profile.content.rules.length > 0 && (
                          <ul className="mt-2 flex flex-col gap-1 text-xs text-muted">
                            {profile.content.rules.map((rule, index) => (
                              <li key={index}>• {rule}</li>
                            ))}
                          </ul>
                        )}
                        <p className="mt-2 text-[11px] text-subtle">
                          Approved {fmtDateTime(profile.approvedAt)}. Approved versions are
                          immutable in the database; edits create a new draft version.
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
