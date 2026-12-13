import "server-only";

import { PLATFORM_PRESETS, type PlatformId } from "@imagineer/director";
import type { AspectRatio as ImageAspect } from "@imagineer/images";
import { approveAndBuild, createSession, loadSession, runOperation } from "@/lib/director/service";
import { enqueueJob, getJob } from "@/lib/connectors/service";
import { listSkills } from "@/lib/skills/service";
import { assertWithinPlan } from "@/lib/usage/service";
import {
  createProject,
  getComposition,
  getRenderDownloadUrl,
  listProjects,
  requestRender,
  type DB,
} from "@/lib/video/service";
import {
  generateCandidates,
  listImageModels,
  proposeFromScene,
  reviewCandidate,
  uploadImageAsset,
} from "@/lib/visual-assets/service";
import { sceneLibraryImage } from "@/lib/visual-assets/placement";
import { insertImageIntoScene } from "@/lib/visual-assets/studio";
import {
  generateSegment,
  listSegments,
  listVoiceConnections,
  listVoices,
  placeSegmentOnTimeline,
} from "@/lib/voice/service";
import type { Database, Json } from "@/lib/supabase/database.types";
import type { Composition } from "@imagineer/video-core";
import { buildConnectorArgs, buildSceneVisualPrompt } from "./connector-args";

/**
 * Quick Reel orchestration: strings the existing engines together into one
 * automated, resumable job. Each exported step does a bounded amount of work so
 * the browser can advance the job without any single request timing out.
 *
 * Nothing here bypasses the normal security model: every call runs under the
 * caller's Supabase session (RLS), and user-initiated only.
 */

export type QuickReelRow = Database["public"]["Tables"]["quick_reels"]["Row"];

/** Every Quick Reel goes into this single project so reels don't pile up. */
export const QUICK_REEL_PROJECT_NAME = "Quick Reels";

export class QuickReelError extends Error {
  constructor(
    message: string,
    readonly code: "forbidden" | "not_found" | "invalid" | "models" | "unknown" = "unknown",
  ) {
    super(message);
    this.name = "QuickReelError";
  }
}

export interface QuickReelInput {
  idea: string;
  platform: PlatformId;
  durationSeconds: number;
  tone?: string;
  audience?: string;
  includeImages: boolean;
  useSkills: boolean;
  /** Optional explicit narrator voice (from the voice picker). */
  voice?: { connectionId: string; voiceId: string; voiceName: string; modelId?: string };
  /** Optional Skill Library entry to steer this reel. */
  skillId?: string;
  /** Optional MCP connector tool that renders each scene's visual. */
  connector?: { id: string; tool: string; args?: Record<string, unknown> };
}

/** Maps a composition canvas to the closest image generation aspect. */
export function aspectForComposition(width: number, height: number): ImageAspect {
  const ratio = width / height;
  if (ratio < 0.7) return "9:16";
  if (ratio < 1) return "4:5";
  if (ratio <= 1.2) return "1:1";
  return "16:9";
}

/** Natural-sounding ElevenLabs voices to prefer when the user didn't choose one. */
const PREFERRED_VOICES = [
  "Rachel",
  "Adam",
  "Antoni",
  "Bella",
  "Elli",
  "Josh",
  "Sam",
  "Aria",
  "Roger",
  "Sarah",
  "Laura",
  "Charlie",
  "George",
  "Callum",
  "Liam",
  "Will",
  "Jessica",
  "Eric",
  "Chris",
  "Brian",
  "Daniel",
  "Lily",
  "Bill",
];

function pickDefaultVoice<T extends { name: string }>(voices: T[]): T | undefined {
  for (const name of PREFERRED_VOICES) {
    const match = voices.find((v) => v.name.toLowerCase().includes(name.toLowerCase()));
    if (match) return match;
  }
  return voices[0];
}

const KNOWN_MESSAGES = new Set([
  "QuickReelError",
  "DirectorServiceError",
  "VoiceError",
  "VisualAssetError",
  "UsageLimitError",
  "VideoError",
]);

export function toQuickReelError(error: unknown): QuickReelError {
  if (error instanceof QuickReelError) return error;
  if (error instanceof Error && KNOWN_MESSAGES.has(error.name)) {
    return new QuickReelError(error.message.slice(0, 400), "unknown");
  }
  return new QuickReelError(
    "Something went wrong building your reel. Please try again.",
    "unknown",
  );
}

async function loadRow(db: DB, id: string): Promise<QuickReelRow> {
  const { data, error } = await db.from("quick_reels").select("*").eq("id", id).maybeSingle();
  if (error) throw new QuickReelError("Could not load that reel.", "unknown");
  if (!data) throw new QuickReelError("That reel no longer exists.", "not_found");
  return data;
}

async function updateRow(db: DB, id: string, patch: Partial<QuickReelRow>) {
  const { error } = await db.from("quick_reels").update(patch).eq("id", id);
  if (error) throw new QuickReelError("Could not update the reel job.", "unknown");
}

/** Compact, human-readable summary of a skill's structured content. */
function summariseContent(content: Record<string, unknown>): string {
  try {
    const raw = JSON.stringify(content);
    return raw === "{}" ? "" : raw.slice(0, 220);
  } catch {
    return "";
  }
}

/**
 * Builds the brief's idea text, folding in the workspace's Skill Library
 * (built-in hooks/frameworks/templates/techniques plus the team's own) so the
 * Director's script and storyboard are shaped by them.
 */
async function buildSteeringIdea(
  db: DB,
  workspaceId: string,
  idea: string,
  useSkills: boolean,
  skillId?: string,
): Promise<string> {
  const skills = await listSkills(db, workspaceId);
  const chosen = skillId ? skills.find((s) => s.id === skillId) : undefined;
  if (!useSkills && !chosen) return idea.slice(0, 2000);
  const ordered = chosen ? [chosen, ...skills.filter((s) => s.id !== chosen.id)] : skills;
  if (ordered.length === 0) return idea.slice(0, 2000);
  const lines = ordered.slice(0, 8).map((s, i) => {
    const detail = s.description ? `: ${s.description}` : "";
    const content = summariseContent(s.content);
    const prefix = i === 0 && chosen ? "PRIMARY SKILL (follow closely): " : "- ";
    return `${prefix}${s.name} (${s.kind})${detail}${content ? ` — ${content}` : ""}`;
  });
  const header = chosen
    ? "Apply these creative skills, following the primary skill closely:"
    : "Apply these creative skills where they fit:";
  const block = `\n\n${header}\n${lines.join("\n")}`;
  const room = Math.max(200, 2000 - block.length);
  return `${idea.slice(0, room)}${block}`.slice(0, 2000);
}

// ─── Steps ──────────────────────────────────────────────────────────────────

export interface StartResult {
  id: string;
  sessionId: string;
  versionId: string;
}

export async function createQuickReel(
  db: DB,
  workspaceId: string,
  input: QuickReelInput,
): Promise<StartResult> {
  const idea = await buildSteeringIdea(db, workspaceId, input.idea, input.useSkills, input.skillId);
  const title =
    (input.idea.split(/[.!?\n]/)[0] ?? "Quick reel").trim().slice(0, 120) || "Quick reel";
  // Reuse one "Quick Reels" project so repeated reels don't exhaust the project
  // quota or clutter the Projects list.
  let projectId = (await listProjects(db, workspaceId)).find(
    (p) => p.name === QUICK_REEL_PROJECT_NAME,
  )?.id;
  if (!projectId) {
    await assertWithinPlan(db, workspaceId, "maxProjects");
    projectId = await createProject(db, {
      workspaceId,
      name: QUICK_REEL_PROJECT_NAME,
      description: "Reels created with Quick Reel.",
    });
  }
  const sessionId = await createSession(db, workspaceId, {
    brief: {
      idea,
      platform: input.platform,
      aspect: PLATFORM_PRESETS[input.platform].aspect,
      durationSeconds: input.durationSeconds,
      tone: input.tone?.trim() || "confident and warm",
      audience: input.audience?.trim() || "general audience",
      language: "en",
    },
    projectId,
    title,
  });
  const loaded = await loadSession(db, sessionId);
  if (!loaded?.current) throw new QuickReelError("Could not start the reel.", "unknown");
  const { data, error } = await db
    .from("quick_reels")
    .insert({
      workspace_id: workspaceId,
      session_id: sessionId,
      title,
      idea: input.idea,
      platform: input.platform,
      duration_seconds: input.durationSeconds,
      tone: input.tone?.trim() || null,
      audience: input.audience?.trim() || null,
      include_images: input.includeImages && !input.connector,
      use_skills: input.useSkills,
      connector_id: input.connector?.id ?? null,
      connector_tool: input.connector?.tool ?? null,
      connector_args: input.connector?.args ? (input.connector.args as Json) : null,
      voice_connection_id: input.voice?.connectionId ?? null,
      voice_id: input.voice?.voiceId ?? null,
      voice_name: input.voice?.voiceName ?? null,
      voice_model: input.voice?.modelId ?? null,
      skill_id: input.skillId ?? null,
      status: "concepts",
      step: 1,
      progress: 0.1,
    })
    .select("id")
    .single();
  if (error) throw new QuickReelError("Could not create the reel job.", "unknown");
  return { id: data.id as string, sessionId, versionId: loaded.current.id };
}

export async function advanceConcepts(db: DB, id: string) {
  const row = await loadRow(db, id);
  if (!row.session_id) throw new QuickReelError("This reel has no director session.", "invalid");
  // Idempotent/resumable: if this stage already ran, don't pay for it again.
  if (row.status !== "concepts" && row.status !== "draft") {
    const loaded = await loadSession(db, row.session_id);
    return { sessionId: row.session_id, versionId: loaded?.current?.id ?? null, skipped: true };
  }
  await assertWithinPlan(db, row.workspace_id, "maxAiGenerationsPerMonth");

  let loaded = await loadSession(db, row.session_id);
  if (!loaded?.current) throw new QuickReelError("That session no longer exists.", "not_found");
  await runOperation(db, row.session_id, loaded.current.id, { type: "generate_concepts" });

  loaded = await loadSession(db, row.session_id);
  const concept = loaded?.current?.document.concepts[0];
  const hook = concept?.hooks[0];
  if (!loaded?.current || !concept || !hook)
    throw new QuickReelError("The model didn't return a usable concept.", "models");

  await runOperation(db, row.session_id, loaded.current.id, {
    type: "select_hook",
    conceptId: concept.id,
    hookId: hook.id,
  });
  const done = await loadSession(db, row.session_id);
  const versionId = done?.current?.id ?? loaded.current.id;
  await updateRow(db, id, { status: "storyboard", step: 2, progress: 0.25 });
  return { sessionId: row.session_id, versionId };
}

export async function advanceStoryboard(db: DB, id: string) {
  const row = await loadRow(db, id);
  if (!row.session_id) throw new QuickReelError("This reel has no director session.", "invalid");
  // Idempotent/resumable: only generate while this is the current stage.
  if (row.status !== "storyboard") {
    const loaded = await loadSession(db, row.session_id);
    return {
      sessionId: row.session_id,
      versionId: loaded?.current?.id ?? null,
      speakers: loaded?.current?.document.cast.map((c) => c.speaker) ?? [],
      skipped: true,
    };
  }
  let loaded = await loadSession(db, row.session_id);
  if (!loaded?.current) throw new QuickReelError("That session no longer exists.", "not_found");
  await runOperation(db, row.session_id, loaded.current.id, { type: "generate_storyboard" });

  loaded = await loadSession(db, row.session_id);
  const doc = loaded?.current?.document;
  if (!loaded?.current || !doc?.storyboard)
    throw new QuickReelError("The model didn't return a storyboard.", "models");

  // Assign the narrator voice (chosen by the user, or a natural default).
  const connections = await listVoiceConnections(db, row.workspace_id);
  const preferredConnection =
    connections.find((c) => c.connectionProvider === "elevenlabs" && c.status === "healthy") ??
    connections.find((c) => c.status === "healthy") ??
    connections[0];
  let versionId = loaded.current.id;
  type VoiceChoice = {
    connectionId: string;
    voiceId: string;
    voiceName?: string;
    modelId?: string;
  };
  let voice: VoiceChoice | undefined = row.voice_id
    ? {
        connectionId: row.voice_connection_id ?? preferredConnection?.id ?? "",
        voiceId: row.voice_id,
        voiceName: row.voice_name ?? undefined,
        modelId: row.voice_model ?? undefined,
      }
    : undefined;
  if (!voice && preferredConnection) {
    let voices: Awaited<ReturnType<typeof listVoices>> = [];
    try {
      voices = await listVoices(db, preferredConnection.id);
    } catch {
      voices = [];
    }
    const picked = pickDefaultVoice(voices);
    if (picked) {
      voice = {
        connectionId: preferredConnection.id,
        voiceId: picked.id,
        voiceName: picked.name,
        modelId: preferredConnection.defaultModelId || undefined,
      };
    }
  }
  if (voice?.connectionId) {
    const speakers = doc.cast.map((c) => c.speaker);
    for (const speaker of speakers) {
      const result = await runOperation(db, row.session_id, versionId, {
        type: "set_voice",
        speaker,
        voice,
      });
      versionId = result.version.id;
    }
  }
  await updateRow(db, id, { status: "narration", step: 3, progress: 0.45 });
  return { sessionId: row.session_id, versionId, speakers: doc.cast.map((c) => c.speaker) };
}

export async function advanceApprove(db: DB, id: string) {
  const row = await loadRow(db, id);
  // Idempotent/resumable: never build a second composition for the same reel.
  if (row.composition_id) {
    return {
      compositionId: row.composition_id,
      projectId: row.project_id ?? "",
      narration: { planned: 0, generated: 0, skipped: [] as string[], failed: [] as string[] },
      skipped: true,
    };
  }
  if (!row.session_id) throw new QuickReelError("This reel has no director session.", "invalid");
  const loaded = await loadSession(db, row.session_id);
  if (!loaded?.current) throw new QuickReelError("That session no longer exists.", "not_found");
  const outcome = await approveAndBuild(db, row.session_id, loaded.current.id, {
    generateNarration: false,
  });
  await updateRow(db, id, {
    project_id: outcome.projectId,
    composition_id: outcome.compositionId,
    status: "narration",
    step: 4,
    progress: 0.55,
  });
  return outcome;
}

export async function advanceNarration(db: DB, id: string, limit = 2) {
  const row = await loadRow(db, id);
  if (!row.composition_id) throw new QuickReelError("This reel has no composition yet.", "invalid");
  const record = await getComposition(db, row.composition_id);
  if (!record?.composition) throw new QuickReelError("The composition has errors.", "invalid");
  const segments = await listSegments(db, row.composition_id, record.composition);
  const pending = segments.filter((s) => !s.onTimeline);
  if (pending.length === 0) {
    await updateRow(db, id, {
      status: row.include_images ? "images" : "rendering",
      step: 5,
      progress: row.include_images ? 0.7 : 0.9,
    });
    return { done: 0, remaining: 0, total: segments.length };
  }

  let done = 0;
  for (const segment of pending.slice(0, limit)) {
    try {
      const outcome = await generateSegment(db, segment.id);
      if (outcome.status === "succeeded") {
        await placeSegmentOnTimeline(db, {
          compositionId: row.composition_id,
          segmentId: segment.id,
          fitScene: true,
          subtitles: true,
        });
        done++;
      }
    } catch {
      // A line that can't be generated must not stop the reel.
    }
  }
  const remaining = Math.max(0, pending.length - done);
  if (remaining === 0) {
    await updateRow(db, id, {
      status: row.include_images ? "images" : "rendering",
      step: 5,
      progress: row.include_images ? 0.7 : 0.9,
    });
  } else {
    await updateRow(db, id, {
      progress: 0.55 + 0.15 * (done / Math.max(1, segments.length)),
    });
  }
  return { done, remaining, total: segments.length };
}

export async function advanceImages(db: DB, id: string, limit = 2) {
  const row = await loadRow(db, id);
  if (!row.include_images || !row.composition_id || !row.session_id) {
    await updateRow(db, id, { status: "rendering", step: 6, progress: 0.9 });
    return { done: 0, remaining: 0, total: 0 };
  }
  const record = await getComposition(db, row.composition_id);
  if (!record?.composition) throw new QuickReelError("The composition has errors.", "invalid");

  const needing = record.composition.scenes.filter(
    (s) => !sceneLibraryImage(record.composition!, s.id),
  );
  if (needing.length === 0) {
    await updateRow(db, id, { status: "rendering", step: 6, progress: 0.9 });
    return { done: 0, remaining: 0, total: 0 };
  }

  const models = (await listImageModels(db, row.workspace_id)).filter(
    (m) => m.live && m.connectionId,
  );
  const model =
    models.find((m) => m.provider === "openai" && /gpt-image|dall-e/i.test(m.id)) ??
    models.find((m) => m.provider === "openai") ??
    models[0];
  if (!model?.connectionId) {
    // No live image provider: continue without visuals rather than failing.
    await updateRow(db, id, { status: "rendering", step: 6, progress: 0.9 });
    return { done: 0, remaining: 0, total: needing.length, skipped: true };
  }

  let done = 0;
  for (const scene of needing.slice(0, limit)) {
    try {
      const proposal = await proposeFromScene(db, {
        sessionId: row.session_id,
        sceneId: scene.id,
        candidates: 1,
        aspectRatio: aspectForComposition(record.composition.width, record.composition.height),
      });
      const visualId = proposal.ids[0];
      if (!visualId) continue;
      const outcome = await generateCandidates(db, {
        visualAssetIds: [visualId],
        provider: model.provider,
        model: model.id,
        connectionId: model.connectionId,
      });
      if (outcome.generated.length === 0) continue;
      await reviewCandidate(db, visualId, "approve");
      const { data: visual } = await db
        .from("visual_assets")
        .select("asset_id")
        .eq("id", visualId)
        .maybeSingle();
      await insertImageIntoScene(db, {
        compositionId: row.composition_id,
        sceneId: scene.id,
        libraryAssetId: visual!.asset_id as string,
        expectedRevision: (await getComposition(db, row.composition_id))!.revision,
      });
      done++;
    } catch {
      // Skip an individual scene that fails; don't abort the reel.
    }
  }
  const remaining = Math.max(0, needing.length - done);
  if (remaining === 0) {
    await updateRow(db, id, { status: "rendering", step: 6, progress: 0.9 });
  } else {
    await updateRow(db, id, { progress: 0.7 + 0.2 * (done / Math.max(1, needing.length)) });
  }
  return { done, remaining, total: needing.length };
}

type ReelScene = Composition["scenes"][number];

function missingVisuals(composition: Composition): ReelScene[] {
  return composition.scenes.filter((scene) => !sceneLibraryImage(composition, scene.id));
}

function sceneVisualPrompt(composition: Composition, scene: ReelScene, idea: string): string {
  const texts = scene.layers
    .flatMap((layer) => (layer.type === "text" ? [layer.text] : []))
    .slice(0, 4);
  return buildSceneVisualPrompt({
    idea,
    sceneName: scene.name ?? scene.id,
    texts,
    width: composition.width,
    height: composition.height,
  });
}

/**
 * Connector-backed visuals: for each scene without an image, enqueue one MCP
 * tool call, wait for the worker, import the first image output into the asset
 * library and insert it into the scene. One enqueue or one import per call so
 * the browser drives a resumable, timeout-safe pipeline.
 */
export async function advanceConnector(db: DB, id: string) {
  const row = await loadRow(db, id);
  if (!row.connector_id || !row.connector_tool || !row.composition_id) {
    await updateRow(db, id, { status: "rendering", step: 6, progress: 0.9 });
    return { done: 0, remaining: 0, total: 0, skipped: true };
  }
  const record = await getComposition(db, row.composition_id);
  if (!record?.composition) throw new QuickReelError("The composition has errors.", "invalid");
  let composition = record.composition;

  if (missingVisuals(composition).length === 0) {
    await updateRow(db, id, { status: "rendering", step: 6, progress: 0.9 });
    return { done: 0, remaining: 0, total: 0 };
  }

  let imported = 0;
  let failed = 0;

  // 1. A job is already in flight (or finished) for a scene.
  if (row.pending_connector_job_id && row.pending_connector_scene_id) {
    const job = await getJob(db, row.pending_connector_job_id);
    if (job && (job.status === "queued" || job.status === "running")) {
      await updateRow(db, id, { status: "connector", step: 5, progress: 0.7 });
      return {
        done: 0,
        remaining: missingVisuals(composition).length,
        total: missingVisuals(composition).length,
        pending: true,
        jobStatus: job.status,
      };
    }
    const sceneId = row.pending_connector_scene_id;
    if (job?.status === "succeeded" && job.images.length > 0) {
      const image = job.images[0]!;
      try {
        const { data: blob, error } = await db.storage.from("connectors").download(image.path);
        if (!error && blob) {
          const asset = await uploadImageAsset(db, {
            workspaceId: row.workspace_id,
            name: `${row.title.slice(0, 120)} · connector`,
            bytes: new Uint8Array(await blob.arrayBuffer()),
            declaredMimeType: image.mimeType,
          });
          const latest = await getComposition(db, row.composition_id);
          if (latest?.composition) {
            await insertImageIntoScene(db, {
              compositionId: row.composition_id,
              sceneId,
              libraryAssetId: asset.id,
              expectedRevision: latest.revision,
            });
            composition = latest.composition;
            imported = 1;
          }
        }
      } catch {
        failed = 1;
      }
    } else if (
      job?.status === "failed" ||
      (job?.status === "succeeded" && job.images.length === 0)
    ) {
      failed = 1;
    }
    await updateRow(db, id, { pending_connector_job_id: null, pending_connector_scene_id: null });
    if (missingVisuals(composition).length === 0) {
      await updateRow(db, id, { status: "rendering", step: 6, progress: 0.9 });
      return { done: imported, remaining: 0, total: 0, failed };
    }
  }

  // 2. Enqueue the next scene's connector call.
  composition = (await getComposition(db, row.composition_id))?.composition ?? composition;
  const needing = missingVisuals(composition);
  if (needing.length === 0) {
    await updateRow(db, id, { status: "rendering", step: 6, progress: 0.9 });
    return { done: imported, remaining: 0, total: 0, failed };
  }
  const scene = needing[0]!;
  const index = composition.scenes.findIndex((entry) => entry.id === scene.id);
  const template =
    row.connector_args &&
    typeof row.connector_args === "object" &&
    !Array.isArray(row.connector_args)
      ? (row.connector_args as Record<string, unknown>)
      : null;
  const args = buildConnectorArgs(template, {
    idea: row.idea,
    sceneId: scene.id,
    sceneName: scene.name ?? scene.id,
    prompt: sceneVisualPrompt(composition, scene, row.idea),
    index: Math.max(0, index),
    width: composition.width,
    height: composition.height,
  });
  try {
    const jobId = await enqueueJob(db, {
      connectorId: row.connector_id,
      kind: "call",
      toolName: row.connector_tool,
      arguments: args,
    });
    await updateRow(db, id, {
      status: "connector",
      step: 5,
      progress: 0.7,
      pending_connector_job_id: jobId,
      pending_connector_scene_id: scene.id,
    });
    return {
      done: imported,
      remaining: needing.length,
      total: needing.length,
      pending: true,
      jobStatus: "queued",
      failed,
    };
  } catch {
    // Connector unavailable (disabled, deleted, or not permitted): render with
    // whatever visuals exist instead of failing the whole reel.
    await updateRow(db, id, { status: "rendering", step: 6, progress: 0.9 });
    return { done: imported, remaining: 0, total: needing.length, failed: failed + 1 };
  }
}

export async function startRender(db: DB, id: string) {
  const row = await loadRow(db, id);
  // Idempotent/resumable: don't queue a second render for the same reel.
  if (row.render_job_id) return { renderJobId: row.render_job_id, skipped: true };
  if (!row.composition_id) throw new QuickReelError("This reel has no composition yet.", "invalid");
  await assertWithinPlan(db, row.workspace_id, "maxRendersPerMonth");
  const renderJobId = await requestRender(db, row.composition_id);
  await updateRow(db, id, {
    render_job_id: renderJobId,
    status: "rendering",
    step: 7,
    progress: 0.95,
  });
  return { renderJobId };
}

export interface QuickReelStatus {
  status: QuickReelRow["status"];
  progress: number;
  step: number;
  render: { status: string; progress: number } | null;
  downloadUrl: string | null;
  compositionId: string | null;
  projectId: string | null;
  error: string | null;
}

export async function getQuickReelStatus(db: DB, id: string): Promise<QuickReelStatus> {
  const row = await loadRow(db, id);
  let render: { status: string; progress: number } | null = null;
  let downloadUrl: string | null = null;
  let status = row.status;
  let error = row.error;

  if (row.render_job_id) {
    const { data: job } = await db
      .from("render_jobs")
      .select("status, progress, error")
      .eq("id", row.render_job_id)
      .maybeSingle();
    if (job) {
      render = { status: job.status, progress: job.progress ?? 0 };
      if (job.status === "succeeded") {
        status = "ready";
        downloadUrl = await getRenderDownloadUrl(db, row.render_job_id, "mp4");
      } else if (job.status === "failed") {
        status = "failed";
        error = job.error ?? "The render failed.";
      }
    }
  }
  if (status !== row.status) {
    await updateRow(db, id, {
      status,
      progress: status === "ready" ? 1 : row.progress,
      error: status === "failed" ? error : null,
    });
  }
  return {
    status,
    progress: row.progress,
    step: row.step,
    render,
    downloadUrl,
    compositionId: row.composition_id,
    projectId: row.project_id,
    error,
  };
}

export interface QuickReelSummary {
  id: string;
  title: string;
  status: QuickReelRow["status"];
  progress: number;
  platform: string;
  durationSeconds: number;
  compositionId: string | null;
  projectId: string | null;
  createdAt: string;
}

export async function listQuickReels(db: DB, workspaceId: string): Promise<QuickReelSummary[]> {
  const { data } = await db
    .from("quick_reels")
    .select(
      "id, title, status, progress, platform, duration_seconds, composition_id, project_id, created_at",
    )
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(20);
  return (data ?? []).map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    progress: r.progress,
    platform: r.platform,
    durationSeconds: r.duration_seconds,
    compositionId: r.composition_id,
    projectId: r.project_id,
    createdAt: r.created_at,
  }));
}
