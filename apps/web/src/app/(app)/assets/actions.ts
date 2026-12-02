"use server";

import "server-only";

import { ASPECT_RATIOS, IMAGE_QUALITIES, type ImageProviderId } from "@imagineer/images";
import { hasRoleAtLeast } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import {
  archiveCandidate,
  generateCandidates,
  proposeCustom,
  proposeFromScene,
  reviewCandidate,
  uploadImageAsset,
  VisualAssetError,
  type GenerationOutcome,
} from "@/lib/visual-assets/service";
import {
  insertImageIntoScene,
  proposeAlternatives,
  removeImageFromScene,
} from "@/lib/visual-assets/studio";

/**
 * Visual Asset Studio actions. Each one re-authenticates, takes the workspace
 * from the session (never the client) and relies on the database's role and
 * workspace checks. Provider keys stay inside the server-side service.
 */

export interface StudioActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  nonce?: number;
}

const UUID = z.uuid();
const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

async function requireMember() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace)
    throw new VisualAssetError("Sign in to use the Visual Asset Studio.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, "member"))
    throw new VisualAssetError(
      "Viewers can browse the library but not change it. Ask an admin for member access.",
      "forbidden",
    );
  return workspace;
}

function fail(error: unknown): StudioActionState {
  if (error instanceof VisualAssetError)
    return { ok: false, error: error.message, nonce: Date.now() };
  console.error(
    "[visual-assets] unexpected error",
    error instanceof Error ? error.name : "unknown",
  );
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

function refresh() {
  revalidatePath("/assets", "layout");
  revalidatePath("/projects", "layout");
  revalidatePath("/director", "layout");
}

/** "provider|model|connectionId" from the model picker. */
const modelChoice = z
  .string()
  .regex(/^(openai|gemini|mock)\|[A-Za-z0-9._:/-]{1,200}\|([0-9a-f-]{36})?$/i, "Choose a model.")
  .transform((v) => {
    const [provider, model, connectionId] = v.split("|");
    return {
      provider: provider!.toLowerCase() as ImageProviderId,
      model: model!,
      connectionId: connectionId || null,
    };
  });

const common = z.object({
  model: modelChoice,
  candidates: z.coerce.number().int().min(1).max(8).default(2),
  quality: z.enum(IMAGE_QUALITIES).default("standard"),
  prompt: z.string().trim().min(1, "Write a prompt.").max(4000),
  negativePrompt: z.string().trim().max(2000).default(""),
});

function summarize(outcome: GenerationOutcome): StudioActionState {
  const made = outcome.generated.length;
  const notes = outcome.warnings.length ? ` ${outcome.warnings.join(" ")}` : "";
  if (outcome.status === "failed")
    return {
      ok: false,
      error: `Generation failed: ${outcome.error?.message ?? "the provider returned no usable image."}`,
      nonce: Date.now(),
    };
  return {
    ok: true,
    message:
      outcome.status === "partial"
        ? `${made} candidate${made === 1 ? "" : "s"} generated; ${outcome.failed.length} failed (${outcome.error?.message ?? "see the candidates"}).${notes}`
        : `${made} candidate${made === 1 ? "" : "s"} ready to review.${notes}`,
    nonce: Date.now(),
  };
}

/** Storyboard scene → (edited) prompt → new proposal → generate. */
export async function generateForSceneAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  try {
    await requireMember();
    const parsed = common
      .extend({ sessionId: UUID, sceneId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) })
      .safeParse(Object.fromEntries(formData));
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };
    const input = parsed.data;
    const db = await createClient();
    const proposal = await proposeFromScene(db, {
      sessionId: input.sessionId,
      sceneId: input.sceneId,
      candidates: input.candidates,
      prompt: input.prompt,
      negativePrompt: input.negativePrompt,
      quality: input.quality,
    });
    const outcome = await generateCandidates(db, { visualAssetIds: proposal.ids, ...input.model });
    refresh();
    return summarize(outcome);
  } catch (error) {
    refresh();
    return fail(error);
  }
}

/** A prompt the user wrote (not tied to a storyboard scene). */
export async function generateCustomAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  try {
    await requireMember();
    const parsed = common
      .extend({ projectId: UUID, aspectRatio: z.enum(ASPECT_RATIOS).default("16:9") })
      .safeParse(Object.fromEntries(formData));
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };
    const input = parsed.data;
    const db = await createClient();
    const ids = await proposeCustom(db, {
      projectId: input.projectId,
      prompt: input.prompt,
      negativePrompt: input.negativePrompt,
      aspectRatio: input.aspectRatio,
      candidates: input.candidates,
      quality: input.quality,
    });
    const outcome = await generateCandidates(db, { visualAssetIds: ids, ...input.model });
    refresh();
    return summarize(outcome);
  } catch (error) {
    refresh();
    return fail(error);
  }
}

/** More alternatives for an existing proposal (optionally with an edited prompt). */
export async function regenerateAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  try {
    await requireMember();
    const parsed = z
      .object({
        batchId: UUID,
        model: modelChoice,
        candidates: z.coerce.number().int().min(1).max(8).default(2),
        prompt: z.string().trim().max(4000).optional(),
      })
      .safeParse(Object.fromEntries(formData));
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };
    const db = await createClient();
    const ids = await proposeAlternatives(db, parsed.data.batchId, parsed.data.candidates, {
      prompt: parsed.data.prompt || undefined,
    });
    const outcome = await generateCandidates(db, { visualAssetIds: ids, ...parsed.data.model });
    refresh();
    return summarize(outcome);
  } catch (error) {
    refresh();
    return fail(error);
  }
}

/** Retries failed (or never-generated) candidates of one proposal. */
export async function retryCandidatesAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  try {
    await requireMember();
    const ids = formData.getAll("candidateId").map(String);
    const parsed = z
      .object({ ids: z.array(UUID).min(1).max(8), model: modelChoice })
      .safeParse({ ids, model: text(formData, "model") });
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };
    const outcome = await generateCandidates(await createClient(), {
      visualAssetIds: parsed.data.ids,
      ...parsed.data.model,
    });
    refresh();
    return summarize(outcome);
  } catch (error) {
    refresh();
    return fail(error);
  }
}

export async function reviewAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  try {
    await requireMember();
    const id = UUID.safeParse(text(formData, "id"));
    const decision = z.enum(["approve", "reject", "archive"]).safeParse(text(formData, "decision"));
    if (!id.success || !decision.success)
      return { ok: false, error: "Unknown candidate.", nonce: Date.now() };
    const note = text(formData, "note").trim().slice(0, 500) || undefined;
    const db = await createClient();
    if (decision.data === "archive") await archiveCandidate(db, id.data, note);
    else await reviewCandidate(db, id.data, decision.data, note);
    refresh();
    return {
      ok: true,
      message:
        decision.data === "approve"
          ? "Approved — it can now be inserted into a scene."
          : decision.data === "reject"
            ? "Rejected. It stays in the history."
            : "Archived.",
      nonce: Date.now(),
    };
  } catch (error) {
    return fail(error);
  }
}

export async function uploadAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  try {
    const workspace = await requireMember();
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0)
      return { ok: false, error: "Choose an image to upload.", nonce: Date.now() };
    const projectId = text(formData, "projectId");
    const result = await uploadImageAsset(await createClient(), {
      workspaceId: workspace.id,
      projectId: projectId && UUID.safeParse(projectId).success ? projectId : null,
      name: file.name.slice(0, 200) || "Upload",
      bytes: new Uint8Array(await file.arrayBuffer()),
      declaredMimeType: file.type || null,
    });
    refresh();
    const stripped = result.removedMetadata.length
      ? ` Removed private metadata: ${result.removedMetadata.join(", ")}.`
      : "";
    return {
      ok: true,
      message: `Uploaded and verified (${result.width}×${result.height}).${stripped}`,
      nonce: Date.now(),
    };
  } catch (error) {
    return fail(error);
  }
}

const sceneTarget = z.object({
  compositionId: UUID,
  sceneId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  revision: z.coerce.number().int().min(1),
});

/** Explicit user action: put an approved library image into a scene (new revision). */
export async function insertIntoSceneAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  try {
    await requireMember();
    const parsed = sceneTarget
      .extend({ libraryAssetId: UUID })
      .safeParse(Object.fromEntries(formData));
    if (!parsed.success)
      return { ok: false, error: "Choose a scene and an image.", nonce: Date.now() };
    const { revision } = await insertImageIntoScene(await createClient(), {
      compositionId: parsed.data.compositionId,
      sceneId: parsed.data.sceneId,
      libraryAssetId: parsed.data.libraryAssetId,
      expectedRevision: parsed.data.revision,
    });
    refresh();
    return { ok: true, message: `Inserted — saved as revision r${revision}.`, nonce: Date.now() };
  } catch (error) {
    return fail(error);
  }
}

export async function removeSceneImageAction(
  _prev: StudioActionState,
  formData: FormData,
): Promise<StudioActionState> {
  try {
    await requireMember();
    const parsed = sceneTarget.safeParse(Object.fromEntries(formData));
    if (!parsed.success) return { ok: false, error: "Unknown scene.", nonce: Date.now() };
    const { revision } = await removeImageFromScene(await createClient(), {
      compositionId: parsed.data.compositionId,
      sceneId: parsed.data.sceneId,
      expectedRevision: parsed.data.revision,
    });
    refresh();
    return {
      ok: true,
      message: `Image removed — saved as revision r${revision}.`,
      nonce: Date.now(),
    };
  } catch (error) {
    return fail(error);
  }
}
