"use server";

import "server-only";

import { MAX_INSTRUCTION_LENGTH } from "@imagineer/code-mode";
import { hasRoleAtLeast } from "@imagineer/shared";
import { LIMITS } from "@imagineer/video-core";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { CodeModeError, proposeCodeChange, type ProposalView } from "@/lib/code-mode/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import {
  getCheckpointSpec,
  getComposition,
  listCheckpoints,
  restoreCheckpoint,
  updateCompositionSpec,
  VideoError,
  type CheckpointSummary,
} from "@/lib/video/service";

/**
 * Code Mode actions. Same rules as every other mutation: re-authenticate, take
 * the workspace from the session, validate input, and let RLS/RPC role checks
 * be the authorization boundary. Saves carry the revision the user edited so
 * a stale editor can never overwrite newer work.
 */

export type CodeActionResult<T = object> =
  | ({ ok: true } & T)
  | {
      ok: false;
      error: string;
      details?: string[];
      /** A newer revision exists; `latest` is it, for merging. */
      conflict?: boolean;
      latest?: LatestVersion;
    };

export interface LatestVersion {
  revision: number;
  specText: string;
  lastChangeSource: string;
  lastChangeSummary: string | null;
}

const uuid = z.uuid();

async function viewer(minRole: "viewer" | "member") {
  const ctx = await getViewerContext();
  const workspace = ctx.activeWorkspace;
  if (!ctx.user || !workspace) throw new VideoError("Sign in to work on videos.", "forbidden");
  if (!hasRoleAtLeast(workspace.role, minRole))
    throw new VideoError(
      "Viewers can watch but not edit. Ask an admin for member access.",
      "forbidden",
    );
  return workspace;
}

function failure(error: unknown): CodeActionResult & { ok: false } {
  if (error instanceof VideoError)
    return {
      ok: false,
      error: error.message,
      details: error.details?.slice(0, 20).map((d) => `${d.path || "(root)"}: ${d.message}`),
      conflict: error.code === "conflict" || undefined,
    };
  if (error instanceof CodeModeError)
    return { ok: false, error: error.message, details: error.details?.slice(0, 10) };
  console.error("[code-mode] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again." };
}

async function latest(compositionId: string): Promise<LatestVersion | undefined> {
  const record = await getComposition(await createClient(), compositionId);
  if (!record) return undefined;
  return {
    revision: record.revision,
    specText: JSON.stringify(record.composition ?? record.rawSpec, null, 2),
    lastChangeSource: record.lastChangeSource,
    lastChangeSummary: record.lastChangeSummary,
  };
}

const proposeSchema = z.object({
  compositionId: uuid,
  draftJson: z.string().max(LIMITS.maxSpecBytes, "The composition is too large."),
  scopeKey: z.string().max(80),
  instruction: z
    .string()
    .trim()
    .min(1, "Describe the change you want.")
    .max(MAX_INSTRUCTION_LENGTH),
});

export async function proposeCodeChangeAction(
  input: z.input<typeof proposeSchema>,
): Promise<CodeActionResult<{ proposal: ProposalView }>> {
  try {
    const workspace = await viewer("member");
    const parsed = proposeSchema.safeParse(input);
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input." };
    const proposal = await proposeCodeChange(await createClient(), {
      workspaceId: workspace.id,
      ...parsed.data,
    });
    return { ok: true, proposal };
  } catch (error) {
    return failure(error);
  }
}

const saveSchema = z.object({
  compositionId: uuid,
  spec: z.string().max(LIMITS.maxSpecBytes, "The composition is too large."),
  expectedRevision: z.number().int().min(1),
  source: z.enum(["code", "ai_assistant", "script"]),
  summary: z.string().trim().max(200).optional(),
});

export async function saveCodeAction(
  input: z.input<typeof saveSchema>,
): Promise<CodeActionResult<{ revision: number }>> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input." };
  try {
    await viewer("member");
    const { revision } = await updateCompositionSpec(
      await createClient(),
      parsed.data.compositionId,
      parsed.data.spec,
      {
        expectedRevision: parsed.data.expectedRevision,
        source: parsed.data.source,
        summary:
          parsed.data.summary ||
          {
            code: "Edited in Code Mode",
            ai_assistant: "AI assistant change",
            script: "Ran a transform script",
          }[parsed.data.source],
      },
    );
    revalidatePath("/projects", "layout");
    return { ok: true, revision };
  } catch (error) {
    const result = failure(error);
    if (result.conflict)
      result.latest = await latest(parsed.data.compositionId).catch(() => undefined);
    return result;
  }
}

export async function listCheckpointsAction(
  compositionId: string,
): Promise<CodeActionResult<{ checkpoints: CheckpointSummary[] }>> {
  try {
    await viewer("viewer");
    if (!uuid.safeParse(compositionId).success) return { ok: false, error: "Invalid composition." };
    return { ok: true, checkpoints: await listCheckpoints(await createClient(), compositionId) };
  } catch (error) {
    return failure(error);
  }
}

export async function checkpointSpecAction(
  checkpointId: string,
): Promise<CodeActionResult<{ revision: number; text: string }>> {
  try {
    await viewer("viewer");
    if (!uuid.safeParse(checkpointId).success) return { ok: false, error: "Invalid checkpoint." };
    const cp = await getCheckpointSpec(await createClient(), checkpointId);
    if (!cp) return { ok: false, error: "That checkpoint no longer exists." };
    return { ok: true, revision: cp.revision, text: JSON.stringify(cp.spec, null, 2) };
  } catch (error) {
    return failure(error);
  }
}

const restoreSchema = z.object({
  compositionId: uuid,
  checkpointId: uuid,
  expectedRevision: z.number().int().min(1),
});

export async function restoreCheckpointAction(
  input: z.input<typeof restoreSchema>,
): Promise<CodeActionResult<{ revision: number }>> {
  const parsed = restoreSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid input." };
  try {
    await viewer("member");
    const db = await createClient();
    const cp = await getCheckpointSpec(db, parsed.data.checkpointId);
    if (!cp || cp.compositionId !== parsed.data.compositionId)
      return { ok: false, error: "That checkpoint isn't part of this composition." };
    const revision = await restoreCheckpoint(
      db,
      parsed.data.checkpointId,
      parsed.data.expectedRevision,
    );
    revalidatePath("/projects", "layout");
    return { ok: true, revision };
  } catch (error) {
    const result = failure(error);
    if (result.conflict)
      result.latest = await latest(parsed.data.compositionId).catch(() => undefined);
    return result;
  }
}
