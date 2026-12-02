import "server-only";

import {
  discoverImageModels,
  getImageProvider,
  IMAGE_USAGE_OPERATION,
  ImageGenerationError,
  imageProviderForConnection,
  normalizeRequest,
  proposeScenePrompt,
  toImageError,
  IMAGE_LIMITS,
  MetadataError,
  sniffFormat,
  stripImageMetadata,
  validateImageBytes,
  type AspectRatio,
  type ImageFormat,
  type ImageModelInfo,
  type ImageProvider,
  type ImageProviderId,
  type ImageQuality,
  type VisualAssetState,
} from "@imagineer/images";
import { recordUsage, unlockConnection, type Deps as ApiHubDeps } from "@/lib/api-hub/service";
import { loadSession } from "@/lib/director/service";
import type { Json } from "@/lib/supabase/database.types";
import {
  attest,
  IntegrityConfigError,
  md5Hex,
  requireIntegrityKey,
  sha256Hex,
  type IntegrityKey,
} from "./integrity";
import type { DB } from "@/lib/video/service";

/** Plain JSON copy for jsonb columns (drops undefined; no class instances). */
const asJson = (value: unknown): Json => JSON.parse(JSON.stringify(value ?? null)) as Json;

/**
 * Visual Asset Studio data layer (generation, review, uploads, access).
 *
 * Every call uses the caller's Supabase session, so RLS and the lifecycle
 * RPCs' role checks are the authorization boundary. Provider keys come only
 * from the API Hub (decrypted per call, server-side) and never leave this
 * module. Provider output and uploads are untrusted until validated. Nothing
 * here edits a composition: approval only makes an asset *available*.
 */

export const ASSETS_BUCKET = "assets";
export const SIGNED_URL_TTL_SECONDS = 300;

export type Deps = ApiHubDeps & {
  /** Test seam: override an image provider adapter. */
  providers?: Partial<Record<ImageProviderId, ImageProvider>>;
};

export class VisualAssetError extends Error {
  constructor(
    message: string,
    readonly code:
      "forbidden" | "not_found" | "invalid" | "limit" | "provider" | "integrity" | "unknown",
    readonly detail?: string,
  ) {
    super(message);
    this.name = "VisualAssetError";
  }
}

function fromDbError(error: { code?: string; message?: string } | null): VisualAssetError {
  switch (error?.code) {
    case "42501":
      return new VisualAssetError(
        "You don't have permission to do that in this workspace.",
        "forbidden",
      );
    case "P0002":
    case "PGRST116":
      return new VisualAssetError("That item no longer exists.", "not_found");
    case "54000":
      return new VisualAssetError(
        "Too many image generations are running. Try again shortly.",
        "limit",
      );
    case "22023":
      // Our RPCs raise user-facing messages with this code.
      return new VisualAssetError(error.message ?? "That isn't allowed right now.", "invalid");
    case "23503":
    case "23514":
      return new VisualAssetError("Some details were not valid.", "invalid");
    default:
      return new VisualAssetError("Something went wrong. Please try again.", "unknown");
  }
}

/** Whether the offline image provider may be used (default: outside production). */
export function isMockImagesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env.IMAGES_MOCK_PROVIDER?.trim().toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return env.NODE_ENV !== "production";
}

/**
 * Image providers allowed to make real (paid) calls. Every connected provider
 * is live by default — credentials still come only from the API Hub, and a
 * workspace generates only through connections it has added. Operators can
 * restrict this with IMAGES_LIVE_PROVIDERS: a comma-separated allow-list
 * ("openai", "gemini") or "none" to turn real calls off entirely.
 */
export function liveImageProviders(env: NodeJS.ProcessEnv = process.env): Set<ImageProviderId> {
  const raw = env.IMAGES_LIVE_PROVIDERS?.trim();
  if (!raw) return new Set<ImageProviderId>(["openai", "gemini"]);
  const out = new Set<ImageProviderId>();
  for (const part of raw.split(",")) {
    const id = part.trim().toLowerCase();
    if (id === "openai" || id === "gemini") out.add(id);
  }
  return out;
}

function provider(id: ImageProviderId, deps: Deps): ImageProvider {
  return deps.providers?.[id] ?? getImageProvider(id, { live: liveImageProviders().has(id) });
}

function integrityKey(): IntegrityKey {
  try {
    return requireIntegrityKey();
  } catch (e) {
    if (e instanceof IntegrityConfigError)
      throw new VisualAssetError(e.message, "integrity", "not_configured");
    throw e;
  }
}

/**
 * Stores bytes at their expected path, then reads the stored object back and
 * re-validates *that* (real format, dimensions, exact hash). Only bytes proven
 * to be in Storage are ever attested — never what we merely meant to upload.
 */
async function storeAndVerify(
  db: DB,
  path: string,
  bytes: Uint8Array,
  expected: { mimeType: string; width: number; height: number; sha256: string },
): Promise<{ md5: string; byteSize: number }> {
  const { error: uploadError } = await db.storage
    .from(ASSETS_BUCKET)
    .upload(path, bytes, { contentType: expected.mimeType, upsert: false });
  if (uploadError)
    throw new VisualAssetError("The file could not be stored. Please try again.", "unknown");
  const { data: blob, error: downloadError } = await db.storage.from(ASSETS_BUCKET).download(path);
  if (downloadError || !blob)
    throw new VisualAssetError(
      "The stored file could not be read back for verification.",
      "integrity",
      "unreadable",
    );
  const stored = new Uint8Array(await blob.arrayBuffer());
  if (sha256Hex(stored) !== expected.sha256)
    throw new VisualAssetError(
      "The stored file doesn't match what was uploaded.",
      "integrity",
      "content_mismatch",
    );
  const check = await validateImageBytes(stored, { declaredMimeType: expected.mimeType });
  if (!check.ok || check.info.width !== expected.width || check.info.height !== expected.height)
    throw new VisualAssetError(
      "The stored file failed image validation.",
      "integrity",
      "invalid_stored_file",
    );
  return { md5: md5Hex(stored), byteSize: stored.length };
}

// ─── Models ────────────────────────────────────────────────────────────────

export interface ImageModelOption extends ImageModelInfo {
  connectionId: string | null;
  connectionLabel: string | null;
  /** False until the adapter performs live calls (Increment 2). */
  live: boolean;
}

/**
 * Image models available to a workspace: discovered from the models the API
 * Hub already lists for each OpenAI/Gemini connection, plus the offline mock.
 */
export async function listImageModels(
  db: DB,
  workspaceId: string,
  deps: Deps = {},
): Promise<ImageModelOption[]> {
  const { data: connections, error } = await db
    .from("api_credentials")
    .select("id, label, provider, api_credential_models(model_id)")
    .eq("workspace_id", workspaceId)
    .in("provider", ["openai", "gemini"]);
  if (error) throw fromDbError(error);
  const options: ImageModelOption[] = [];
  for (const c of connections ?? []) {
    const imageProvider = imageProviderForConnection(c.provider);
    if (!imageProvider) continue;
    const ids = ((c.api_credential_models as unknown as { model_id: string }[] | null) ?? []).map(
      (m) => m.model_id,
    );
    for (const model of discoverImageModels(imageProvider, ids)) {
      options.push({
        ...model,
        connectionId: c.id,
        connectionLabel: c.label,
        live: provider(imageProvider, deps).live,
      });
    }
  }
  if (isMockImagesEnabled()) {
    for (const model of discoverImageModels("mock", ["mock-image-1"])) {
      options.push({ ...model, connectionId: null, connectionLabel: null, live: true });
    }
  }
  return options;
}

// ─── Proposals ─────────────────────────────────────────────────────────────

/** Proposes candidates from an AI Director storyboard scene's visual direction. */
export async function proposeFromScene(
  db: DB,
  input: {
    sessionId: string;
    sceneId: string;
    candidates: number;
    aspectRatio?: AspectRatio;
    /** The user's edit of the proposal; the AI proposal is kept as provenance. */
    prompt?: string;
    negativePrompt?: string;
    quality?: ImageQuality;
  },
): Promise<{
  ids: string[];
  prompt: string;
  negativePrompt: string | null;
  aspectRatio: AspectRatio;
}> {
  const session = await loadSession(db, input.sessionId);
  const doc = session?.current?.document;
  if (!session || !doc)
    throw new VisualAssetError("That storyboard no longer exists.", "not_found");
  const scene = doc.storyboard?.scenes.find((s) => s.id === input.sceneId);
  if (!doc.storyboard || !scene)
    throw new VisualAssetError("That scene isn't in the current storyboard.", "not_found");

  const proposal = proposeScenePrompt({
    brief: doc.brief,
    scene,
    palette: doc.storyboard.palette,
    aspectRatio: input.aspectRatio,
  });
  const prompt = input.prompt?.trim() || proposal.prompt;
  const negativePrompt =
    input.negativePrompt !== undefined
      ? input.negativePrompt.trim() || null
      : proposal.negativePrompt;
  const { data, error } = await db.rpc("propose_visual_assets", {
    p_project_id: session.session.projectId,
    p_prompt: prompt,
    p_negative_prompt: negativePrompt ?? "",
    p_aspect_ratio: proposal.aspectRatio,
    p_candidates: input.candidates,
    p_quality: input.quality ?? "standard",
    p_source_session_id: input.sessionId,
    p_source_version_id: session.current!.id,
    p_source_scene_id: scene.id,
    p_proposed_prompt: proposal.prompt,
  });
  if (error) throw fromDbError(error);
  return {
    ids: (data as string[] | null) ?? [],
    prompt,
    negativePrompt,
    aspectRatio: proposal.aspectRatio,
  };
}

/** Proposes candidates from a prompt the user wrote. */
export async function proposeCustom(
  db: DB,
  input: {
    projectId: string;
    prompt: string;
    negativePrompt?: string;
    aspectRatio: AspectRatio;
    candidates: number;
    outputFormat?: ImageFormat;
    quality?: ImageQuality;
  },
): Promise<string[]> {
  const { data, error } = await db.rpc("propose_visual_assets", {
    p_project_id: input.projectId,
    p_prompt: input.prompt.trim(),
    p_negative_prompt: input.negativePrompt ?? "",
    p_aspect_ratio: input.aspectRatio,
    p_candidates: input.candidates,
    p_output_format: input.outputFormat ?? "png",
    p_quality: input.quality ?? "standard",
  });
  if (error) throw fromDbError(error);
  return (data as string[] | null) ?? [];
}

// ─── Generation ────────────────────────────────────────────────────────────

interface CandidateRow {
  id: string;
  workspace_id: string;
  batch_id: string;
  candidate_index: number;
  prompt: string;
  negative_prompt: string | null;
  aspect_ratio: string;
  output_format: string;
  quality: string;
  params: unknown;
  status: VisualAssetState;
}

export interface GenerationOutcome {
  attemptId: string;
  status: "succeeded" | "partial" | "failed";
  generated: string[];
  failed: string[];
  warnings: string[];
  error?: { code: string; message: string };
}

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/**
 * Generates images for proposed (or failed) candidates of one proposal:
 * start attempt → provider call → validate every image as untrusted → store
 * privately → record → usage ledger → close attempt. Never approves anything.
 */
export async function generateCandidates(
  db: DB,
  input: {
    visualAssetIds: string[];
    provider: ImageProviderId;
    model: string;
    connectionId?: string | null;
  },
  deps: Deps = {},
): Promise<GenerationOutcome> {
  if (input.visualAssetIds.length === 0)
    throw new VisualAssetError("Choose at least one candidate.", "invalid");
  const adapter = provider(input.provider, deps);
  if (input.provider === "mock" && !isMockImagesEnabled())
    throw new VisualAssetError("The offline image generator is disabled.", "invalid");
  // Fail fast — before starting an attempt or decrypting any key.
  if (!adapter.live)
    throw new VisualAssetError(
      `${adapter.label} image generation isn't enabled yet.`,
      "provider",
      "not_enabled",
    );
  if (adapter.apiProvider && !input.connectionId)
    throw new VisualAssetError(`Choose a ${adapter.label} connection from the API Hub.`, "invalid");
  // Without an integrity key nothing could ever be completed: refuse up front.
  const key = integrityKey();

  const { data: rows, error } = await db
    .from("visual_assets")
    .select(
      "id, workspace_id, batch_id, candidate_index, prompt, negative_prompt, aspect_ratio, output_format, quality, params, status",
    )
    .in("id", input.visualAssetIds);
  if (error) throw fromDbError(error);
  const candidates = ((rows ?? []) as CandidateRow[]).sort(
    (a, b) => a.candidate_index - b.candidate_index,
  );
  if (candidates.length !== input.visualAssetIds.length)
    throw new VisualAssetError("Some candidates no longer exist.", "not_found");
  const first = candidates[0]!;
  if (candidates.some((c) => c.batch_id !== first.batch_id))
    throw new VisualAssetError("Generate candidates from one proposal at a time.", "invalid");

  let request;
  try {
    request = normalizeRequest(
      input.provider,
      {
        model: input.model,
        prompt: first.prompt,
        negativePrompt: first.negative_prompt ?? undefined,
        aspectRatio: first.aspect_ratio as AspectRatio,
        candidates: candidates.length,
        quality: first.quality as ImageQuality,
        outputFormat: first.output_format as ImageFormat,
        providerSettings: (first.params ?? {}) as Record<string, string | number | boolean>,
      },
      adapter.capabilities(input.model),
    );
    // Provider-specific combinations (e.g. transparent needs PNG/WebP), before any attempt.
    adapter.validate?.(request);
  } catch (e) {
    throw new VisualAssetError((e as Error).message, "invalid");
  }
  // If the model returns fewer images per request, generate the first N now.
  const batch = candidates.slice(0, request.candidates);
  const workspaceId = first.workspace_id;

  const { data: attemptId, error: startError } = await db.rpc("start_visual_generation", {
    p_visual_asset_ids: batch.map((c) => c.id),
    p_provider: input.provider,
    p_model: input.model,
    p_request: asJson({ ...request, provider: undefined }),
    p_connection_provider: adapter.apiProvider ?? undefined,
    p_credential_id: input.connectionId ?? undefined,
  });
  if (startError) throw fromDbError(startError);
  const attempt = attemptId as string;

  const finish = async (
    images: number,
    usageEventId: number | null,
    failure?: { code: string; message: string },
    usageDetails?: Record<string, number>,
  ): Promise<GenerationOutcome["status"]> => {
    const { data, error: finishError } = await db.rpc("finish_visual_attempt", {
      p_attempt_id: attempt,
      p_images_billed: images,
      p_usage_event_id: usageEventId ?? undefined,
      p_error_code: failure?.code,
      p_error: failure?.message,
      p_usage_details: usageDetails ? asJson(usageDetails) : undefined,
    });
    if (finishError) throw fromDbError(finishError);
    return data as GenerationOutcome["status"];
  };
  const usage = async (succeeded: boolean, images: number, latencyMs: number) =>
    adapter.apiProvider
      ? recordUsage(db, {
          workspaceId,
          credentialId: input.connectionId ?? null,
          provider: adapter.apiProvider,
          model: input.model,
          operation: IMAGE_USAGE_OPERATION,
          succeeded,
          outputTokens: images,
          unit: "images",
          latencyMs,
        }).catch(() => null)
      : null;

  const started = performance.now();
  let result;
  try {
    const ctx = adapter.apiProvider
      ? await unlockConnection(db, input.connectionId!, deps).then((c) => ({
          apiKey: c.apiKey,
          baseUrl: c.baseUrl,
          fetch: deps.fetch,
        }))
      : { apiKey: "", baseUrl: "" };
    result = await adapter.generate(ctx, request);
  } catch (e) {
    const err =
      e instanceof VisualAssetError
        ? new ImageGenerationError("provider_error", e.message)
        : toImageError(e);
    const usageId = await usage(false, 0, Math.round(performance.now() - started));
    const failure = { code: err.code, message: err.message };
    const status = await finish(0, usageId, failure);
    return {
      attemptId: attempt,
      status,
      generated: [],
      failed: batch.map((c) => c.id),
      warnings: request.warnings,
      error: failure,
    };
  }
  const latencyMs = Math.round(performance.now() - started);

  const generated: string[] = [];
  let invalid = 0;
  let unverified = 0;
  for (const [i, candidate] of batch.entries()) {
    const image = result.images[i];
    if (!image) break;
    // Provider output is untrusted: check real format, dimensions and size.
    const check = await validateImageBytes(image.data, {
      declaredMimeType: image.declaredMimeType,
    });
    if (!check.ok) {
      invalid++;
      continue;
    }
    const { info } = check;
    const path = `${workspaceId}/generated/${candidate.id}.${EXTENSIONS[info.mimeType]}`;
    let stored: { md5: string; byteSize: number };
    try {
      stored = await storeAndVerify(db, path, image.data, info);
    } catch {
      unverified++;
      continue;
    }
    const attested = {
      kind: "generated" as const,
      subjectId: candidate.id,
      attemptId: attempt,
      workspaceId,
      storagePath: path,
      mimeType: info.mimeType,
      byteSize: stored.byteSize,
      width: info.width,
      height: info.height,
      sha256: info.sha256,
      md5: stored.md5,
    };
    const { error: completeError } = await db.rpc("complete_visual_candidate", {
      p_visual_asset_id: candidate.id,
      p_attempt_id: attempt,
      p_mime_type: info.mimeType,
      p_byte_size: stored.byteSize,
      p_width: info.width,
      p_height: info.height,
      p_sha256: info.sha256,
      p_md5: stored.md5,
      p_attestation: attest(attested, key),
      p_provenance: asJson({
        provider: result.provider,
        model: result.model,
        requestId: result.metadata.requestId,
        createdAt: result.metadata.createdAt,
        revisedPrompt: image.revisedPrompt,
        seed: image.seed,
        providerImageId: image.providerImageId,
        requestedSize: request.size,
        // The normalized settings actually sent (the prompt is on the candidate row).
        requestSettings: {
          aspectRatio: request.aspectRatio,
          quality: request.quality,
          outputFormat: request.outputFormat,
          candidates: request.candidates,
          providerSettings: request.providerSettings,
        },
        warnings: request.warnings,
        ...(result.metadata.extra ? { extra: result.metadata.extra } : {}),
      }),
      // Only what the provider itself stated — never inferred.
      p_licence: result.licence ? asJson(result.licence) : undefined,
    });
    if (!completeError) generated.push(candidate.id);
  }

  const usageId = await usage(true, result.usage.images, latencyMs);
  // Provider-reported numbers for the attempt record (never priced here).
  const usageDetails: Record<string, number> = { images: result.usage.images };
  for (const [k, v] of Object.entries(result.usage.details ?? {}))
    if (Number.isFinite(v) && v >= 0) usageDetails[k] = v;
  if (result.usage.requests !== undefined) usageDetails.requests = result.usage.requests;
  const stoppedEarly = result.metadata.extra?.stoppedEarly;
  const failure =
    typeof stoppedEarly === "string"
      ? {
          code: stoppedEarly,
          message: `The provider stopped after ${result.images.length} of ${request.candidates} image(s).`,
        }
      : invalid > 0
        ? {
            code: "invalid_image",
            message: `${invalid} image(s) from the provider failed validation and were discarded.`,
          }
        : unverified > 0
          ? {
              code: "integrity",
              message: `${unverified} image(s) couldn't be verified in storage and were not registered.`,
            }
          : undefined;
  const status = await finish(result.usage.images, usageId, failure, usageDetails);
  return {
    attemptId: attempt,
    status,
    generated,
    failed: batch.map((c) => c.id).filter((id) => !generated.includes(id)),
    warnings: request.warnings,
    ...(failure ? { error: failure } : {}),
  };
}

// ─── Review ────────────────────────────────────────────────────────────────

export async function reviewCandidate(
  db: DB,
  visualAssetId: string,
  decision: "approve" | "reject",
  note?: string,
): Promise<VisualAssetState> {
  const { data, error } = await db.rpc("review_visual_asset", {
    p_visual_asset_id: visualAssetId,
    p_decision: decision,
    p_note: note?.slice(0, 500),
  });
  if (error) throw fromDbError(error);
  return data as VisualAssetState;
}

export async function archiveCandidate(
  db: DB,
  visualAssetId: string,
  note?: string,
): Promise<void> {
  const { error } = await db.rpc("archive_visual_asset", {
    p_visual_asset_id: visualAssetId,
    p_note: note?.slice(0, 500),
  });
  if (error) throw fromDbError(error);
}

// ─── Library uploads & access ──────────────────────────────────────────────

/**
 * Adds an uploaded image to the asset library:
 * validate (real format, dimensions, size, MIME agreement) → strip private
 * metadata (EXIF/GPS, XMP, IPTC, comments, C2PA, trailing data; orientation
 * and colour profiles kept) → re-validate → register with SHA-256 + MD5 →
 * store → read back and verify the stored bytes → attest → complete. The
 * database marks it ready only if Storage's own size/MD5 agree and the
 * attestation verifies. We never fetch user-supplied URLs.
 */
export async function uploadImageAsset(
  db: DB,
  input: {
    workspaceId: string;
    projectId?: string | null;
    name: string;
    bytes: Uint8Array;
    declaredMimeType?: string | null;
  },
): Promise<{
  id: string;
  width: number;
  height: number;
  mimeType: string;
  orientation: number | null;
  removedMetadata: string[];
}> {
  const key = integrityKey();
  if (input.bytes.length > IMAGE_LIMITS.maxBytes) {
    const tooLarge = await validateImageBytes(input.bytes);
    throw new VisualAssetError(
      tooLarge.ok ? "The file is too large." : tooLarge.message,
      "invalid",
      "too_large",
    );
  }
  // Identify the real format from magic bytes; anything that isn't PNG/JPEG/WebP
  // gets the validator's precise rejection (SVG, GIF, HTML, …).
  const format = sniffFormat(input.bytes);
  if (format !== "png" && format !== "jpeg" && format !== "webp") {
    const rejected = await validateImageBytes(input.bytes, {
      declaredMimeType: input.declaredMimeType,
    });
    throw new VisualAssetError(
      rejected.ok ? "Only PNG, JPEG and WebP images are accepted." : rejected.message,
      "invalid",
      rejected.ok ? "unsupported_format" : rejected.code,
    );
  }
  // Strip first (removes private metadata and anything appended after the
  // image), then validate the cleaned bytes strictly — those are what we store.
  let stripped;
  try {
    stripped = stripImageMetadata(input.bytes, format);
  } catch (e) {
    if (e instanceof MetadataError) throw new VisualAssetError(e.message, "invalid", "corrupt");
    throw e;
  }
  const check = await validateImageBytes(stripped.bytes, {
    declaredMimeType: input.declaredMimeType,
  });
  if (!check.ok) throw new VisualAssetError(check.message, "invalid", check.code);
  const { info } = check;
  const md5 = md5Hex(stripped.bytes);
  const name =
    input.name
      .replace(/[\u0000-\u001f]/g, "")
      .trim()
      .slice(0, 200) || "Untitled image";

  const { data, error } = await db.rpc("create_asset_upload", {
    p_workspace_id: input.workspaceId,
    // Optional: workspace-level uploads have no project (the RPC accepts null).
    p_project_id: (input.projectId ?? null) as unknown as string,
    p_name: name,
    p_mime_type: info.mimeType,
    p_byte_size: info.byteSize,
    p_width: info.width,
    p_height: info.height,
    p_sha256: info.sha256,
    p_md5: md5,
  });
  if (error) throw fromDbError(error);
  const row = (data as { id: string; storage_path: string }[] | null)?.[0];
  if (!row) throw new VisualAssetError("The upload could not be registered.", "unknown");

  const stored = await storeAndVerify(db, row.storage_path, stripped.bytes, info);
  const attestation = attest(
    {
      kind: "upload",
      subjectId: row.id,
      attemptId: null,
      workspaceId: input.workspaceId,
      storagePath: row.storage_path,
      mimeType: info.mimeType,
      byteSize: stored.byteSize,
      width: info.width,
      height: info.height,
      sha256: info.sha256,
      md5: stored.md5,
    },
    key,
  );
  const { error: completeError } = await db.rpc("complete_asset_upload", {
    p_asset_id: row.id,
    p_attestation: attestation,
  });
  if (completeError) throw fromDbError(completeError);
  return {
    id: row.id,
    width: info.width,
    height: info.height,
    mimeType: info.mimeType,
    orientation: stripped.orientation,
    removedMetadata: stripped.removed,
  };
}

/** Short-lived signed URL for a ready asset (RLS decides who can see it). */
export async function getAssetSignedUrl(db: DB, assetId: string): Promise<string | null> {
  const { data, error } = await db
    .from("assets")
    .select("storage_path, status")
    .eq("id", assetId)
    .maybeSingle();
  if (error) throw fromDbError(error);
  if (!data || data.status !== "ready") return null;
  const { data: signed, error: signError } = await db.storage
    .from(ASSETS_BUCKET)
    .createSignedUrl(data.storage_path, SIGNED_URL_TTL_SECONDS);
  if (signError || !signed) return null;
  return signed.signedUrl;
}

export interface CandidateSummary {
  id: string;
  batchId: string;
  status: VisualAssetState;
  prompt: string;
  provider: string | null;
  model: string | null;
  sourceSceneId: string | null;
  assetId: string | null;
  errorCode: string | null;
  updatedAt: string;
}

export async function listCandidates(db: DB, projectId: string): Promise<CandidateSummary[]> {
  const { data, error } = await db
    .from("visual_assets")
    .select(
      "id, batch_id, status, prompt, provider, model, source_scene_id, asset_id, error_code, updated_at",
    )
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw fromDbError(error);
  return (data ?? []).map((r) => ({
    id: r.id,
    batchId: r.batch_id,
    status: r.status,
    prompt: r.prompt,
    provider: r.provider,
    model: r.model,
    sourceSceneId: r.source_scene_id,
    assetId: r.asset_id,
    errorCode: r.error_code,
    updatedAt: r.updated_at,
  }));
}

/** The audit trail of one candidate, oldest first. */
export async function candidateHistory(
  db: DB,
  visualAssetId: string,
): Promise<
  {
    from: VisualAssetState | null;
    to: VisualAssetState;
    note: string | null;
    actor: string | null;
    at: string;
  }[]
> {
  const { data, error } = await db
    .from("visual_asset_events")
    .select("from_status, to_status, note, actor, created_at")
    .eq("visual_asset_id", visualAssetId)
    .order("id", { ascending: true });
  if (error) throw fromDbError(error);
  return (data ?? []).map((e) => ({
    from: e.from_status,
    to: e.to_status,
    note: e.note,
    actor: e.actor,
    at: e.created_at,
  }));
}
