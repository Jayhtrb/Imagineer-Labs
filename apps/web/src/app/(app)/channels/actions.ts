"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  approveChannelProfile,
  createChannelProfileDraft,
  deleteDraftChannelProfile,
  getChannelProfile,
  updateChannelProfileDraft,
} from "@/lib/production/profiles";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

export interface ChannelFormState {
  error?: string;
}

function field(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function jsonField<T>(formData: FormData, key: string, fallback: T): T {
  const raw = field(formData, key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function contentFromForm(formData: FormData) {
  const palette = field(formData, "palette")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 12);
  const rules = field(formData, "rules")
    .split("\n")
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 20);
  const durationRaw = Number(field(formData, "defaultDurationSeconds"));
  const duration =
    Number.isFinite(durationRaw) && durationRaw >= 5 && durationRaw <= 600
      ? Math.round(durationRaw)
      : 60;
  return {
    identity: field(formData, "identity"),
    audience: field(formData, "audience"),
    tone: field(formData, "tone"),
    language: field(formData, "language") || "en",
    defaultPlatform: field(formData, "defaultPlatform") || "youtube",
    defaultDurationSeconds: duration,
    aspectRatio: field(formData, "aspectRatio") || "16:9",
    visualStyle: {
      palette,
      motion: field(formData, "motion"),
      typography: field(formData, "typography"),
      notes: field(formData, "visualNotes"),
    },
    narration: {
      enabled: formData.get("narrationEnabled") === "on",
      connectionId: field(formData, "narrationConnectionId") || null,
      voiceId: field(formData, "voiceId") || null,
      voiceName: field(formData, "voiceName") || null,
      modelId: field(formData, "narrationModelId") || null,
      pace: field(formData, "pace") || "measured",
      notes: field(formData, "narrationNotes"),
    },
    formats: jsonField<unknown[]>(formData, "formatsJson", []),
    recurringAssets: jsonField<unknown[]>(formData, "recurringAssetsJson", []),
    rules,
  };
}

export async function saveChannelProfileAction(
  _prev: ChannelFormState,
  formData: FormData,
): Promise<ChannelFormState> {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) return { error: "Sign in to edit channel profiles." };
  if (!hasRoleAtLeast(workspace.role, "member")) {
    return { error: "You need member access to edit channel profiles." };
  }
  const profileId = field(formData, "profileId");
  const fromProfileId = field(formData, "fromProfileId");
  const name = field(formData, "name");
  try {
    const db = await createClient();
    const content = contentFromForm(formData);
    if (profileId) {
      const existing = await getChannelProfile(db, profileId);
      if (!existing) return { error: "That channel profile no longer exists." };
      if (existing.status !== "draft") {
        return {
          error:
            "Approved brand preferences can't be overwritten. Create a new draft version instead.",
        };
      }
      await updateChannelProfileDraft(db, profileId, { name, content });
    } else if (fromProfileId) {
      const source = await getChannelProfile(db, fromProfileId);
      if (!source) return { error: "The source channel profile no longer exists." };
      await createChannelProfileDraft(db, {
        workspaceId: workspace.id,
        name,
        content,
        slug: source.slug,
      });
    } else {
      await createChannelProfileDraft(db, { workspaceId: workspace.id, name, content });
    }
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Could not save the channel profile.",
    };
  }
  revalidatePath("/channels");
  redirect("/channels");
}

export async function approveChannelProfileAction(formData: FormData): Promise<void> {
  const profileId = field(formData, "profileId");
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!profileId) redirect("/channels");
  if (!viewer.user || !workspace || !hasRoleAtLeast(workspace.role, "member")) {
    redirect(
      `/channels?error=${encodeURIComponent("You need member access to approve profiles.")}`,
    );
  }
  try {
    const db = await createClient();
    await approveChannelProfile(db, profileId, viewer.user.id);
  } catch (error) {
    redirect(
      `/channels?error=${encodeURIComponent(
        error instanceof Error ? error.message : "Could not approve the channel profile.",
      )}`,
    );
  }
  revalidatePath("/channels");
}

export async function deleteDraftChannelProfileAction(formData: FormData): Promise<void> {
  const profileId = field(formData, "profileId");
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!profileId) redirect("/channels");
  if (!viewer.user || !workspace || !hasRoleAtLeast(workspace.role, "member")) {
    redirect(`/channels?error=${encodeURIComponent("You need member access to delete drafts.")}`);
  }
  try {
    const db = await createClient();
    await deleteDraftChannelProfile(db, profileId);
  } catch (error) {
    redirect(
      `/channels?error=${encodeURIComponent(
        error instanceof Error ? error.message : "Could not delete the draft.",
      )}`,
    );
  }
  revalidatePath("/channels");
}
