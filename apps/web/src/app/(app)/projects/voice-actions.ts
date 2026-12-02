"use server";

import "server-only";

import { hasRoleAtLeast } from "@imagineer/shared";
import { voiceSettingsSchema, VoiceError, type Voice } from "@imagineer/voice";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { VideoError } from "@/lib/video/service";
import { placeOptionsSchema, segmentInputSchema } from "@/lib/voice/schemas";
import {
  createSegment,
  deleteSegment,
  generateSegment,
  listVoices,
  placeSegmentOnTimeline,
  previewVoice,
  selectTake,
} from "@/lib/voice/service";
import type { VideoActionState } from "./actions";

/**
 * Voice engine actions. Provider keys are decrypted only inside the voice
 * service on the server; nothing returned here contains key material.
 */

async function requireMember() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace)
    throw new VoiceError("invalid_request", "Sign in to work on narration.");
  if (!hasRoleAtLeast(workspace.role, "member")) {
    throw new VoiceError(
      "invalid_request",
      "Viewers can listen but not generate. Ask an admin for member access.",
    );
  }
  return workspace;
}

function failure(error: unknown): VideoActionState {
  if (error instanceof VoiceError || error instanceof VideoError) {
    return { ok: false, error: error.message, nonce: Date.now() };
  }
  console.error("[voice] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

const num = (value: string) => (value.trim() === "" ? undefined : Number(value));

function refresh() {
  revalidatePath("/projects", "layout");
}

export async function createSegmentAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  try {
    const workspace = await requireMember();
    const settings = voiceSettingsSchema.safeParse({
      speed: num(text(formData, "speed")),
      stability: num(text(formData, "stability")),
      emotion: text(formData, "emotion") || undefined,
      delivery: text(formData, "delivery") || undefined,
      pitch: num(text(formData, "pitch")),
      loudness: num(text(formData, "loudness")),
      temperature: num(text(formData, "temperature")),
      sampleRate: num(text(formData, "sampleRate")),
      audioCodec: text(formData, "audioCodec") || undefined,
    });
    if (!settings.success)
      return { ok: false, error: "Some voice settings are out of range.", nonce: Date.now() };
    const parsed = segmentInputSchema.safeParse({
      projectId: text(formData, "projectId"),
      compositionId: text(formData, "compositionId"),
      sceneId: text(formData, "sceneId"),
      role: text(formData, "role") || "voiceover",
      speaker: text(formData, "speaker"),
      connectionId: text(formData, "connectionId"),
      voiceId: text(formData, "voiceId"),
      voiceName: text(formData, "voiceName") || undefined,
      modelId: text(formData, "modelId"),
      language: text(formData, "language"),
      script: text(formData, "script"),
      settings: settings.data,
    });
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };

    const db = await createClient();
    const segmentId = await createSegment(db, workspace.id, parsed.data);
    let message = "Narration segment added.";
    if (formData.get("generateNow") === "on") {
      const outcome = await generateSegment(db, segmentId);
      message =
        outcome.status === "succeeded"
          ? `Segment added and generated (${(outcome.durationMs / 1000).toFixed(1)}s).`
          : `Segment added, but generation failed: ${outcome.error}`;
    }
    refresh();
    return { ok: true, message, nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function generateSegmentAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  try {
    await requireMember();
    const outcome = await generateSegment(await createClient(), text(formData, "segmentId"));
    refresh();
    if (outcome.status === "failed") return { ok: false, error: outcome.error, nonce: Date.now() };
    const notes = outcome.warnings.length ? ` Note: ${outcome.warnings.join(" ")}` : "";
    return {
      ok: true,
      message: `Generated ${(outcome.durationMs / 1000).toFixed(1)}s of audio.${notes}`,
      nonce: Date.now(),
    };
  } catch (error) {
    return failure(error);
  }
}

export async function selectTakeAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  try {
    await requireMember();
    await selectTake(
      await createClient(),
      text(formData, "segmentId"),
      text(formData, "generationId"),
    );
    refresh();
    return { ok: true, message: "Take selected.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function placeSegmentAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  try {
    await requireMember();
    const parsed = placeOptionsSchema.safeParse({
      compositionId: text(formData, "compositionId"),
      segmentId: text(formData, "segmentId"),
      fitScene: formData.get("fitScene") !== "off",
      subtitles: formData.get("subtitles") !== "off",
    });
    if (!parsed.success) return { ok: false, error: "Unknown segment.", nonce: Date.now() };
    await placeSegmentOnTimeline(await createClient(), parsed.data);
    refresh();
    return { ok: true, message: "Placed on the timeline.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function deleteSegmentAction(
  _prev: VideoActionState,
  formData: FormData,
): Promise<VideoActionState> {
  try {
    await requireMember();
    await deleteSegment(await createClient(), text(formData, "segmentId"));
    refresh();
    return { ok: true, message: "Segment deleted.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export interface VoiceListResult {
  voices?: (Voice & { preview?: string | null })[];
  error?: string;
}

const MODEL_ID = /^[A-Za-z0-9:._/-]{1,100}$/;
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

/** Voices for a connection (keys stay server-side; previews are public sample URLs or short clips). */
export async function listVoicesAction(
  connectionId: string,
  modelId?: string,
): Promise<VoiceListResult> {
  try {
    await requireMember();
    if (connectionId !== "mock" && !/^[0-9a-f-]{36}$/i.test(connectionId))
      return { error: "Unknown connection." };
    if (modelId !== undefined && !MODEL_ID.test(modelId)) return { error: "Unknown model." };
    const voices = await listVoices(await createClient(), connectionId, {}, { modelId });
    return { voices: voices.slice(0, 300) };
  } catch (error) {
    return { error: error instanceof VoiceError ? error.message : "Could not load voices." };
  }
}

export async function previewVoiceAction(
  connectionId: string,
  voice: Voice,
  options: { modelId?: string; language?: string } = {},
): Promise<{ url?: string | null; error?: string }> {
  try {
    await requireMember();
    const modelId = options.modelId && MODEL_ID.test(options.modelId) ? options.modelId : undefined;
    const language =
      options.language && LANGUAGE.test(options.language) ? options.language : undefined;
    return {
      url: await previewVoice(await createClient(), connectionId, voice, {}, { modelId, language }),
    };
  } catch (error) {
    return { error: error instanceof VoiceError ? error.message : "Could not preview this voice." };
  }
}
