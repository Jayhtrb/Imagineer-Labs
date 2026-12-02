import "server-only";

import {
  proposeScenePrompt,
  type AspectRatio,
  type ImageFormat,
  type ImageQuality,
  type VisualAssetState,
} from "@imagineer/images";
import type { Composition } from "@imagineer/video-core";
import { loadSession } from "@/lib/director/service";
import { getComposition, saveComposition, VideoError, type DB } from "@/lib/video/service";
import { placeLibraryImage, referencedLibraryAssets, removeSceneImage } from "./placement";
import { ASSETS_BUCKET, VisualAssetError } from "./service";

/**
 * Visual Asset Studio read models and composition insertion (Phase 5.5).
 * Everything runs on the caller's Supabase session: RLS limits reads to the
 * caller's workspaces, the lifecycle RPCs check roles, and the database
 * re-validates every library reference a composition save contains.
 */

/** Gallery/preview URLs: short-lived, re-issued on every page load. */
export const GALLERY_URL_TTL_SECONDS = 900;

export interface StudioImage {
  assetId: string;
  url: string | null;
  width: number;
  height: number;
  mimeType: string;
  byteSize: number;
  sha256: string;
}

export interface StudioEvent {
  from: VisualAssetState | null;
  to: VisualAssetState;
  note: string | null;
  at: string;
}

export interface StudioCandidate {
  id: string;
  batchId: string;
  index: number;
  status: VisualAssetState;
  prompt: string;
  proposedPrompt: string | null;
  negativePrompt: string | null;
  aspectRatio: AspectRatio;
  quality: ImageQuality;
  outputFormat: ImageFormat;
  provider: string | null;
  model: string | null;
  sourceSessionId: string | null;
  sourceSceneId: string | null;
  provenance: {
    requestId?: string;
    revisedPrompt?: string;
    warnings?: string[];
    createdAt?: string;
  };
  errorCode: string | null;
  error: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  attachedCompositionId: string | null;
  attachedRevision: number | null;
  createdAt: string;
  updatedAt: string;
  image: StudioImage | null;
  history: StudioEvent[];
}

interface AssetRow {
  id: string;
  workspace_id: string;
  project_id: string | null;
  origin: "upload" | "generated";
  status: "pending" | "ready" | "archived";
  name: string;
  storage_path: string;
  mime_type: string;
  byte_size: number;
  width: number;
  height: number;
  sha256: string;
  verified_at: string | null;
  created_at: string;
}

const ASSET_COLUMNS =
  "id, workspace_id, project_id, origin, status, name, storage_path, mime_type, byte_size, width, height, sha256, verified_at, created_at";

async function signPaths(db: DB, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!paths.length) return out;
  const { data } = await db.storage
    .from(ASSETS_BUCKET)
    .createSignedUrls(paths, GALLERY_URL_TTL_SECONDS);
  for (const entry of data ?? [])
    if (entry.path && entry.signedUrl) out.set(entry.path, entry.signedUrl);
  return out;
}

async function loadAssets(db: DB, ids: string[]): Promise<AssetRow[]> {
  if (!ids.length) return [];
  const { data, error } = await db.from("assets").select(ASSET_COLUMNS).in("id", ids);
  if (error) throw new VisualAssetError("Could not load the asset library.", "unknown");
  return (data ?? []) as AssetRow[];
}

function toImage(row: AssetRow | undefined, urls: Map<string, string>): StudioImage | null {
  if (!row || row.status !== "ready") return null;
  return {
    assetId: row.id,
    url: urls.get(row.storage_path) ?? null,
    width: row.width,
    height: row.height,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    sha256: row.sha256,
  };
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** Every candidate of a project (newest first), with images, provenance and history. */
export async function loadProjectCandidates(db: DB, projectId: string): Promise<StudioCandidate[]> {
  const { data, error } = await db
    .from("visual_assets")
    .select(
      "id, batch_id, candidate_index, status, prompt, proposed_prompt, negative_prompt, aspect_ratio, quality, output_format, provider, model, source_session_id, source_scene_id, provenance, error_code, error, review_note, reviewed_at, attached_composition_id, attached_revision, asset_id, created_at, updated_at",
    )
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .order("candidate_index")
    .limit(400);
  if (error) throw new VisualAssetError("Could not load candidates.", "unknown");
  const rows = data ?? [];
  const assets = await loadAssets(
    db,
    rows.flatMap((r) => (r.asset_id ? [r.asset_id] : [])),
  );
  const byId = new Map(assets.map((a) => [a.id, a]));
  const urls = await signPaths(
    db,
    assets.filter((a) => a.status === "ready").map((a) => a.storage_path),
  );

  const history = new Map<string, StudioEvent[]>();
  if (rows.length) {
    const { data: events } = await db
      .from("visual_asset_events")
      .select("visual_asset_id, from_status, to_status, note, created_at")
      .in(
        "visual_asset_id",
        rows.map((r) => r.id),
      )
      .order("id", { ascending: true })
      .limit(4000);
    for (const e of events ?? []) {
      const list = history.get(e.visual_asset_id) ?? [];
      list.push({ from: e.from_status, to: e.to_status, note: e.note, at: e.created_at });
      history.set(e.visual_asset_id, list);
    }
  }

  return rows.map((r) => {
    const p = (r.provenance ?? {}) as Record<string, unknown>;
    return {
      id: r.id,
      batchId: r.batch_id,
      index: r.candidate_index,
      status: r.status,
      prompt: r.prompt,
      proposedPrompt: r.proposed_prompt,
      negativePrompt: r.negative_prompt,
      aspectRatio: r.aspect_ratio as AspectRatio,
      quality: r.quality as ImageQuality,
      outputFormat: r.output_format as ImageFormat,
      provider: r.provider,
      model: r.model,
      sourceSessionId: r.source_session_id,
      sourceSceneId: r.source_scene_id,
      provenance: {
        requestId: str(p.requestId),
        revisedPrompt: str(p.revisedPrompt),
        warnings: Array.isArray(p.warnings)
          ? p.warnings.filter((w): w is string => typeof w === "string")
          : undefined,
        createdAt: str(p.createdAt),
      },
      errorCode: r.error_code,
      error: r.error,
      reviewNote: r.review_note,
      reviewedAt: r.reviewed_at,
      attachedCompositionId: r.attached_composition_id,
      attachedRevision: r.attached_revision,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      image: r.asset_id ? toImage(byId.get(r.asset_id), urls) : null,
      history: history.get(r.id) ?? [],
    };
  });
}

// ─── Library ───────────────────────────────────────────────────────────────

export interface LibraryItem {
  id: string;
  origin: "upload" | "generated";
  name: string;
  projectId: string | null;
  projectName: string | null;
  createdAt: string;
  image: StudioImage;
  /** Approved (or a member's upload) and integrity-verified: insertable into compositions. */
  usable: boolean;
  candidate: {
    id: string;
    status: VisualAssetState;
    prompt: string;
    proposedPrompt: string | null;
    provider: string | null;
    model: string | null;
    sourceSessionId: string | null;
    sourceSceneId: string | null;
    attachedCompositionId: string | null;
  } | null;
}

/** Ready assets of the workspace (optionally one project), newest first. */
export async function listLibrary(
  db: DB,
  workspaceId: string,
  options: { projectId?: string } = {},
): Promise<LibraryItem[]> {
  let query = db
    .from("assets")
    .select(ASSET_COLUMNS)
    .eq("workspace_id", workspaceId)
    .eq("status", "ready")
    .order("created_at", { ascending: false })
    .limit(500);
  if (options.projectId) query = query.eq("project_id", options.projectId);
  const { data, error } = await query;
  if (error) throw new VisualAssetError("Could not load the asset library.", "unknown");
  const assets = (data ?? []) as AssetRow[];
  if (!assets.length) return [];

  const [{ data: candidates }, { data: projects }, urls] = await Promise.all([
    db
      .from("visual_assets")
      .select(
        "id, asset_id, status, prompt, proposed_prompt, provider, model, source_session_id, source_scene_id, attached_composition_id",
      )
      .in(
        "asset_id",
        assets.map((a) => a.id),
      ),
    db.from("projects").select("id, name").eq("workspace_id", workspaceId),
    signPaths(
      db,
      assets.map((a) => a.storage_path),
    ),
  ]);
  const byAsset = new Map((candidates ?? []).map((c) => [c.asset_id, c]));
  const projectNames = new Map((projects ?? []).map((p) => [p.id, p.name]));

  return assets.map((a) => {
    const c = byAsset.get(a.id);
    return {
      id: a.id,
      origin: a.origin,
      name: a.name,
      projectId: a.project_id,
      projectName: a.project_id ? (projectNames.get(a.project_id) ?? null) : null,
      createdAt: a.created_at,
      image: toImage(a, urls)!,
      usable:
        !!a.verified_at &&
        (a.origin === "upload" || c?.status === "approved" || c?.status === "attached"),
      candidate: c
        ? {
            id: c.id,
            status: c.status,
            prompt: c.prompt,
            proposedPrompt: c.proposed_prompt,
            provider: c.provider,
            model: c.model,
            sourceSessionId: c.source_session_id,
            sourceSceneId: c.source_scene_id,
            attachedCompositionId: c.attached_composition_id,
          }
        : null,
    };
  });
}

// ─── Director scenes ───────────────────────────────────────────────────────

export interface SceneProposal {
  sceneId: string;
  title: string;
  purpose: string;
  headline: string;
  prompt: string;
  negativePrompt: string | null;
  aspectRatio: AspectRatio;
}

/** AI prompt proposals for every storyboard scene (pure; nothing is stored). */
export async function sceneProposals(
  db: DB,
  sessionId: string,
): Promise<{
  sessionId: string;
  versionId: string;
  title: string;
  scenes: SceneProposal[];
} | null> {
  const loaded = await loadSession(db, sessionId);
  const doc = loaded?.current?.document;
  if (!loaded || !doc?.storyboard) return null;
  return {
    sessionId: loaded.session.id,
    versionId: loaded.current!.id,
    title: loaded.session.title,
    scenes: doc.storyboard.scenes.map((scene) => {
      const p = proposeScenePrompt({ brief: doc.brief, scene, palette: doc.storyboard!.palette });
      return {
        sceneId: scene.id,
        title: scene.title,
        purpose: scene.purpose,
        headline: scene.visual.headline ?? "",
        prompt: p.prompt,
        negativePrompt: p.negativePrompt,
        aspectRatio: p.aspectRatio,
      };
    }),
  };
}

/** Storyboard sessions of a project that have scenes (newest first). */
export async function projectStoryboards(
  db: DB,
  projectId: string,
): Promise<{ id: string; title: string; compositionId: string | null; updatedAt: string }[]> {
  const { data } = await db
    .from("director_sessions")
    .select("id, title, composition_id, updated_at, status")
    .eq("project_id", projectId)
    .neq("status", "archived")
    .order("updated_at", { ascending: false })
    .limit(20);
  return (data ?? []).map((s) => ({
    id: s.id,
    title: s.title,
    compositionId: s.composition_id,
    updatedAt: s.updated_at,
  }));
}

/** New candidates from an existing proposal: same prompt, source and settings. */
export async function proposeAlternatives(
  db: DB,
  batchId: string,
  candidates: number,
  overrides: { prompt?: string; negativePrompt?: string } = {},
): Promise<string[]> {
  const { data: first, error } = await db
    .from("visual_assets")
    .select(
      "project_id, prompt, proposed_prompt, negative_prompt, aspect_ratio, output_format, quality, params, source_session_id, source_version_id, source_scene_id",
    )
    .eq("batch_id", batchId)
    .order("candidate_index")
    .limit(1)
    .maybeSingle();
  if (error || !first) throw new VisualAssetError("That proposal no longer exists.", "not_found");
  const { data, error: proposeError } = await db.rpc("propose_visual_assets", {
    p_project_id: first.project_id,
    p_prompt: (overrides.prompt ?? first.prompt).trim(),
    p_negative_prompt: overrides.negativePrompt ?? first.negative_prompt ?? "",
    p_aspect_ratio: first.aspect_ratio,
    p_candidates: candidates,
    p_output_format: first.output_format,
    p_quality: first.quality,
    p_params: first.params ?? {},
    p_source_session_id: first.source_session_id ?? undefined,
    p_source_version_id: first.source_version_id ?? undefined,
    p_source_scene_id: first.source_scene_id ?? undefined,
    p_proposed_prompt: first.proposed_prompt ?? undefined,
  });
  if (proposeError)
    throw new VisualAssetError(
      proposeError.message || "Could not propose alternatives.",
      "invalid",
    );
  return (data as string[] | null) ?? [];
}

// ─── Composition insertion ─────────────────────────────────────────────────

function toVisualError(e: unknown): VisualAssetError {
  if (e instanceof VisualAssetError) return e;
  if (e instanceof VideoError)
    return new VisualAssetError(
      e.message,
      e.code === "conflict" ? "invalid" : e.code === "forbidden" ? "forbidden" : "invalid",
    );
  return new VisualAssetError(
    e instanceof Error ? e.message : "Could not update the scene.",
    "invalid",
  );
}

/**
 * Explicit user action: show an approved library image in one scene. Saved as
 * a new composition revision (the replaced one stays as a checkpoint). The
 * database independently re-checks workspace, readiness, integrity, hash and
 * approval, and marks the candidate attached.
 */
export async function insertImageIntoScene(
  db: DB,
  input: {
    compositionId: string;
    sceneId: string;
    libraryAssetId: string;
    expectedRevision: number;
  },
): Promise<{ revision: number }> {
  const record = await getComposition(db, input.compositionId);
  if (!record) throw new VisualAssetError("That composition no longer exists.", "not_found");
  if (!record.composition)
    throw new VisualAssetError("Fix the composition's errors in Code Mode first.", "invalid");

  const [asset] = await loadAssets(db, [input.libraryAssetId]);
  if (!asset || asset.workspace_id !== record.workspaceId)
    throw new VisualAssetError("That image isn't in this workspace's library.", "forbidden");
  if (asset.status !== "ready" || !asset.verified_at)
    throw new VisualAssetError("That image hasn't passed integrity verification.", "integrity");
  let label = asset.name;
  if (asset.origin === "generated") {
    const { data: candidate } = await db
      .from("visual_assets")
      .select("status, prompt")
      .eq("asset_id", asset.id)
      .maybeSingle();
    if (!candidate || (candidate.status !== "approved" && candidate.status !== "attached"))
      throw new VisualAssetError("Approve this image before inserting it into a scene.", "invalid");
    label = candidate.prompt;
  }

  let next: Composition;
  try {
    next = placeLibraryImage(record.composition, input.sceneId, {
      libraryAssetId: asset.id,
      sha256: asset.sha256,
      width: asset.width,
      height: asset.height,
      label,
    });
  } catch (e) {
    throw toVisualError(e);
  }
  const sceneName = record.composition.scenes.find((s) => s.id === input.sceneId)?.name;
  try {
    const revision = await saveComposition(db, input.compositionId, next, {
      expectedRevision: input.expectedRevision,
      source: "visual_assets",
      summary: `Set image for ${sceneName ?? input.sceneId}`,
    });
    return { revision };
  } catch (e) {
    throw toVisualError(e);
  }
}

/** Explicit user action: remove the studio image from a scene (new revision). */
export async function removeImageFromScene(
  db: DB,
  input: { compositionId: string; sceneId: string; expectedRevision: number },
): Promise<{ revision: number }> {
  const record = await getComposition(db, input.compositionId);
  if (!record?.composition)
    throw new VisualAssetError("That composition can't be edited right now.", "invalid");
  try {
    const next = removeSceneImage(record.composition, input.sceneId);
    const sceneName = record.composition.scenes.find((s) => s.id === input.sceneId)?.name;
    const revision = await saveComposition(db, input.compositionId, next, {
      expectedRevision: input.expectedRevision,
      source: "visual_assets",
      summary: `Removed image from ${sceneName ?? input.sceneId}`,
    });
    return { revision };
  } catch (e) {
    throw toVisualError(e);
  }
}

/**
 * Preview URLs (composition asset key → signed URL) for the library images a
 * composition references. Only assets of the composition's own workspace that
 * are ready and whose hash matches the pinned SHA-256 resolve.
 */
export async function resolveLibraryImageUrls(
  db: DB,
  workspaceId: string,
  c: Composition | null,
): Promise<Record<string, string>> {
  if (!c) return {};
  const ids = referencedLibraryAssets(c);
  if (!ids.length) return {};
  const rows = (await loadAssets(db, ids)).filter(
    (a) => a.workspace_id === workspaceId && a.status === "ready",
  );
  const byId = new Map(rows.map((a) => [a.id, a]));
  const urls = await signPaths(
    db,
    rows.map((a) => a.storage_path),
  );
  const out: Record<string, string> = {};
  for (const [key, asset] of Object.entries(c.assets)) {
    if (asset.kind !== "library_image") continue;
    const row = byId.get(asset.libraryAssetId);
    const url = row && row.sha256 === asset.sha256 ? urls.get(row.storage_path) : undefined;
    if (url) out[key] = url;
  }
  return out;
}
