"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import {
  advanceApprove,
  advanceConcepts,
  advanceConnector,
  advanceImages,
  advanceNarration,
  advanceStoryboard,
  createQuickReel,
  getQuickReelStatus,
  QuickReelError,
  startRender,
  toQuickReelError,
  type QuickReelInput,
} from "@/lib/quick-reel/service";
import {
  quickReelInputSchema,
  QUICK_REEL_STAGES,
  type QuickReelStage,
} from "@/lib/quick-reel/schemas";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

/**
 * Quick Reel actions. The browser advances the job one bounded step at a time;
 * every action re-authenticates and runs under the caller's RLS session.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface StartState {
  ok: boolean;
  id?: string;
  error?: string;
}

export interface AdvanceState {
  ok: boolean;
  stage?: QuickReelStage;
  data?: unknown;
  error?: string;
}

export interface StatusState {
  ok: boolean;
  status?: string;
  progress?: number;
  step?: number;
  render?: { status: string; progress: number } | null;
  downloadUrl?: string | null;
  compositionId?: string | null;
  projectId?: string | null;
  error?: string | null;
}

async function requireMember() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) throw new QuickReelError("Sign in to build a reel.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, "member")) {
    throw new QuickReelError(
      "Viewers can't build reels. Ask an admin for member access.",
      "forbidden",
    );
  }
  return workspace;
}

function failure(error: unknown): { ok: false; error: string } {
  const mapped = toQuickReelError(error);
  if (mapped.message.startsWith("Something went wrong building")) {
    console.error("[quick-reel] unexpected error", error instanceof Error ? error.name : "unknown");
  }
  return { ok: false, error: mapped.message };
}

export async function startQuickReelAction(input: {
  idea: string;
  platform: string;
  durationSeconds: number | string;
  tone?: string;
  audience?: string;
  includeImages: boolean;
  useSkills: boolean;
  voice?: { connectionId: string; voiceId: string; voiceName: string; modelId?: string };
  skillId?: string;
  connector?: { id: string; tool: string; args?: Record<string, unknown> };
}): Promise<StartState> {
  try {
    const workspace = await requireMember();
    if (input.connector && !hasRoleAtLeast(workspace.role, "admin")) {
      return { ok: false, error: "Only workspace admins can use connector visuals." };
    }
    const parsed = quickReelInputSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
    }
    const db = await createClient();
    const input2: QuickReelInput = {
      ...(parsed.data as QuickReelInput),
      ...(input.voice ? { voice: input.voice } : {}),
      ...(input.skillId ? { skillId: input.skillId } : {}),
      ...(input.connector ? { connector: input.connector } : {}),
    };
    const result = await createQuickReel(db, workspace.id, input2);
    revalidatePath("/quick-reel");
    return { ok: true, id: result.id };
  } catch (error) {
    return failure(error);
  }
}

export async function advanceQuickReelAction(input: {
  id: string;
  stage: QuickReelStage;
}): Promise<AdvanceState> {
  try {
    await requireMember();
    if (!UUID.test(input.id)) return { ok: false, error: "Unknown reel." };
    if (!QUICK_REEL_STAGES.includes(input.stage)) return { ok: false, error: "Unknown stage." };
    const db = await createClient();
    let data: unknown;
    switch (input.stage) {
      case "concepts":
        data = await advanceConcepts(db, input.id);
        break;
      case "storyboard":
        data = await advanceStoryboard(db, input.id);
        break;
      case "approve":
        data = await advanceApprove(db, input.id);
        break;
      case "narration":
        data = await advanceNarration(db, input.id, 2);
        break;
      case "images":
        data = await advanceImages(db, input.id, 1);
        break;
      case "connector":
        data = await advanceConnector(db, input.id);
        break;
      case "render":
        data = await startRender(db, input.id);
        break;
    }
    revalidatePath("/quick-reel");
    return { ok: true, stage: input.stage, data: JSON.parse(JSON.stringify(data)) as unknown };
  } catch (error) {
    return failure(error);
  }
}

export async function quickReelStatusAction(id: string): Promise<StatusState> {
  try {
    await requireMember();
    if (!UUID.test(id)) return { ok: false, error: "Unknown reel." };
    const status = await getQuickReelStatus(await createClient(), id);
    return { ok: true, ...status };
  } catch (error) {
    return failure(error);
  }
}
