import "server-only";

import {
  channelProfileContentSchema,
  slugifyChannelName,
  type ChannelProfileContent,
  type ChannelProfileRecord,
  type ChannelProfileStatus,
} from "@imagineer/production";
import { z } from "zod";
import type { DB } from "@/lib/video/service";
import type { Database, Json } from "@/lib/supabase/database.types";

type Row = Database["public"]["Tables"]["channel_profiles"]["Row"];
type Insert = Database["public"]["Tables"]["channel_profiles"]["Insert"];

const nameSchema = z.string().trim().min(2, "Give the channel a name.").max(120);
const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{1,48}$/, "Use lowercase letters, numbers and dashes.");

function toProfile(row: Row): ChannelProfileRecord {
  const parsed = channelProfileContentSchema.safeParse(row.content);
  const content = parsed.success ? parsed.data : channelProfileContentSchema.parse({});
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    slug: row.slug,
    name: row.name,
    version: row.version,
    status: row.status as ChannelProfileStatus,
    content,
    approvedAt: row.approved_at,
    approvedBy: row.approved_by,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listChannelProfiles(
  db: DB,
  workspaceId: string,
): Promise<ChannelProfileRecord[]> {
  const { data, error } = await db
    .from("channel_profiles")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("slug", { ascending: true })
    .order("version", { ascending: false });
  if (error) throw new Error(`Could not load channel profiles: ${error.message}`);
  return (data ?? []).map(toProfile);
}

export async function getChannelProfile(
  db: DB,
  profileId: string,
): Promise<ChannelProfileRecord | null> {
  const { data, error } = await db
    .from("channel_profiles")
    .select("*")
    .eq("id", profileId)
    .maybeSingle();
  if (error) throw new Error(`Could not load the channel profile: ${error.message}`);
  return data ? toProfile(data) : null;
}

export async function getLatestApprovedProfile(
  db: DB,
  workspaceId: string,
): Promise<ChannelProfileRecord | null> {
  const { data, error } = await db
    .from("channel_profiles")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("status", "approved")
    .order("approved_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load the channel profile: ${error.message}`);
  return data ? toProfile(data) : null;
}

/**
 * Resolves the profile a production should use. A profile must be approved
 * before a run can rely on it; without an explicit id the most recently
 * approved profile is used (or none, which is allowed).
 */
export async function resolveChannelProfileForRun(
  db: DB,
  workspaceId: string,
  profileId?: string | null,
): Promise<ChannelProfileRecord | null> {
  if (profileId) {
    const profile = await getChannelProfile(db, profileId);
    if (!profile || profile.workspaceId !== workspaceId) {
      throw new Error("That channel profile is not in this workspace.");
    }
    if (profile.status !== "approved") {
      throw new Error("Approve this channel profile before using it in a production.");
    }
    return profile;
  }
  return getLatestApprovedProfile(db, workspaceId);
}

async function nextVersion(db: DB, workspaceId: string, slug: string): Promise<number> {
  const { data, error } = await db
    .from("channel_profiles")
    .select("version")
    .eq("workspace_id", workspaceId)
    .eq("slug", slug)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not resolve the channel profile version: ${error.message}`);
  return (data?.version ?? 0) + 1;
}

export async function createChannelProfileDraft(
  db: DB,
  input: {
    workspaceId: string;
    name: string;
    content: unknown;
    slug?: string | null;
  },
): Promise<ChannelProfileRecord> {
  const name = nameSchema.parse(input.name);
  const content = channelProfileContentSchema.parse(input.content) as ChannelProfileContent;
  const slug = slugSchema.parse(input.slug ?? slugifyChannelName(name));
  const version = await nextVersion(db, input.workspaceId, slug);
  const row: Insert = {
    workspace_id: input.workspaceId,
    slug,
    name,
    version,
    status: "draft",
    content: content as unknown as Json,
  };
  const { data, error } = await db.from("channel_profiles").insert(row).select("*").single();
  if (error) throw new Error(`Could not create the channel profile: ${error.message}`);
  return toProfile(data);
}

/** Creates the next draft version of an existing profile (same slug). */
export async function createChannelProfileVersionDraft(
  db: DB,
  input: { workspaceId: string; sourceProfileId: string },
): Promise<ChannelProfileRecord> {
  const source = await getChannelProfile(db, input.sourceProfileId);
  if (!source || source.workspaceId !== input.workspaceId) {
    throw new Error("That channel profile no longer exists.");
  }
  return createChannelProfileDraft(db, {
    workspaceId: input.workspaceId,
    name: source.name,
    content: source.content,
    slug: source.slug,
  });
}

/** Edits a draft only. Approved versions are immutable in the database. */
export async function updateChannelProfileDraft(
  db: DB,
  profileId: string,
  input: { name: string; content: unknown },
): Promise<ChannelProfileRecord> {
  const existing = await getChannelProfile(db, profileId);
  if (!existing) throw new Error("That channel profile no longer exists.");
  if (existing.status !== "draft") {
    throw new Error(
      "Approved brand preferences can't be overwritten. Create a new draft version instead.",
    );
  }
  const name = nameSchema.parse(input.name);
  const content = channelProfileContentSchema.parse(input.content) as ChannelProfileContent;
  const { data, error } = await db
    .from("channel_profiles")
    .update({ name, content: content as unknown as Json })
    .eq("id", profileId)
    .eq("status", "draft")
    .select("*")
    .single();
  if (error) throw new Error(`Could not update the channel profile: ${error.message}`);
  return toProfile(data);
}

/** One-way approval of a draft. The updated row is then immutable. */
export async function approveChannelProfile(
  db: DB,
  profileId: string,
  userId: string,
): Promise<ChannelProfileRecord> {
  const { data, error } = await db
    .from("channel_profiles")
    .update({
      status: "approved",
      approved_at: new Date().toISOString(),
      approved_by: userId,
    })
    .eq("id", profileId)
    .eq("status", "draft")
    .select("*")
    .single();
  if (error) throw new Error(`Could not approve the channel profile: ${error.message}`);
  return toProfile(data);
}

export async function deleteDraftChannelProfile(db: DB, profileId: string): Promise<void> {
  const { data, error } = await db
    .from("channel_profiles")
    .delete()
    .eq("id", profileId)
    .eq("status", "draft")
    .select("id");
  if (error) throw new Error(`Could not delete the draft: ${error.message}`);
  if (!data?.length) throw new Error("Only draft channel profiles can be deleted.");
}
