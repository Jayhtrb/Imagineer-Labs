import "server-only";

import { handoffStudioProjectToProduction } from "@/lib/browser-studio/handoff";
import {
  createStudioVersion,
  getStudioProject,
  getStudioSignedUrl,
} from "@/lib/browser-studio/service";
import type { StudioProjectRow, StudioVersionRow } from "@/lib/browser-studio/types";
import { getBrowserRenderJobRows } from "@/lib/production/browser-jobs";
import type { Json } from "@/lib/supabase/database.types";
import { uploadImageAsset } from "@/lib/visual-assets/service";
import type { DB } from "@/lib/video/service";
import {
  analyzeReferenceImage,
  generateCinematicScenePlan,
  summarizeGeneration,
  type CinematicGenerationSummary,
  type ReferenceAnalysis,
  type ReferenceAnalysisResult,
} from "./ai";
import { compileCinematicScene, buildCinematicPreviewHtml } from "./engine";
import {
  CINEMATIC_BUCKET,
  CINEMATIC_QUALITY_PRESETS,
  CINEMATIC_REFERENCE_BUCKET,
  CINEMATIC_SCENE_KIND,
  CINEMATIC_TEMPLATE_IDS,
  cinematicSceneDurationSeconds,
  cinematicQualityWarnings,
  parseCinematicSceneSpec,
  safeParseCinematicSceneSpec,
  type CinematicOrientation,
  type CinematicQuality,
  type CinematicSceneSpec,
  type CinematicTemplateId,
} from "./types";

/**
 * Cinematic Scene Studio data/service layer.
 *
 * Persistence deliberately reuses the existing Browser Studio tables — no
 * migration is required:
 *   - `browser_studio_projects` (kind = "cinematic-scene") stores the brief,
 *     template choice, reference-image metadata and generation provenance.
 *   - `browser_studio_versions` stores the canonical CinematicSceneSpec in
 *     `data`, the editable Three.js source files in `files`, and the render
 *     job/clip provenance in `render_job_id` / `clip_*`.
 *   - `browser_render_jobs` and the existing browser renderer worker render
 *     the compiled scene; `browser-renders` holds the MP4 clip.
 *   - Sending to production reuses the existing Browser Studio hand-off, so
 *     narration, music, subtitles, mixed assembly and final encoding stay in
 *     the existing Autopilot/FFmpeg workflow.
 */

export class CinematicSceneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CinematicSceneError";
  }
}

export interface CinematicReferenceView {
  assetId: string;
  name: string;
  url: string | null;
  analysis: ReferenceAnalysis | null;
  analysisModel: string | null;
}

export interface CinematicClipView {
  status: "none" | "queued" | "rendering" | "done" | "failed";
  jobId: string | null;
  storagePath: string | null;
  url: string | null;
  quality: CinematicQuality | null;
  progress: number | null;
  error: string | null;
}

export interface CinematicSceneView {
  id: string;
  name: string;
  prompt: string;
  spec: CinematicSceneSpec;
  versionId: string;
  versionNumber: number;
  versionLabel: string;
  source: string;
  updatedAt: string;
  createdAt: string;
  reference: CinematicReferenceView | null;
  generation: CinematicGenerationSummary | null;
  clip: CinematicClipView;
  previewUrl: string;
  templateName: string;
  qualityWarnings: Partial<Record<CinematicQuality, string>>;
}

interface ProjectMetadataShape {
  studio?: string;
  engine?: string;
  prompt?: string;
  templateChoice?: string;
  reference?: {
    assetId?: string;
    name?: string;
    storagePath?: string | null;
    mimeType?: string;
    width?: number;
    height?: number;
    analysis?: ReferenceAnalysis;
    analysisProvider?: string;
    analysisModel?: string;
  };
  generation?: CinematicGenerationSummary;
}

const PROJECT_COLUMNS =
  "id, workspace_id, name, description, brief, kind, template_id, control_mode, status, current_version_id, metadata, created_by, created_at, updated_at";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PROMPT = 1800;
const MAX_REFERENCE_BYTES = 6 * 1024 * 1024;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function projectMetadata(project: StudioProjectRow): ProjectMetadataShape {
  return asRecord(project.metadata) as ProjectMetadataShape;
}

function specFromVersion(version: StudioVersionRow): CinematicSceneSpec | null {
  const parsed = safeParseCinematicSceneSpec(version.data);
  return parsed.ok ? parsed.spec : null;
}

function standardVersionSize(orientation: CinematicOrientation) {
  return orientation === "portrait"
    ? { width: 1080, height: 1920, fps: 30 }
    : { width: 1920, height: 1080, fps: 30 };
}

function templateName(spec: CinematicSceneSpec): string {
  return spec.template
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Keeps a scene version's persisted render state aligned with its browser job. */
async function syncClipState(
  db: DB,
  workspaceId: string,
  version: StudioVersionRow,
): Promise<{
  version: StudioVersionRow;
  jobStatus: string | null;
  progress: number | null;
  error: string | null;
  quality: CinematicQuality | null;
}> {
  if (!version.render_job_id) {
    return { version, jobStatus: null, progress: null, error: null, quality: null };
  }
  let rows;
  try {
    rows = await getBrowserRenderJobRows(db, [version.render_job_id]);
  } catch {
    return { version, jobStatus: null, progress: null, error: null, quality: null };
  }
  const row = rows[0];
  if (!row) return { version, jobStatus: null, progress: null, error: null, quality: null };
  const diag = asRecord(version.diagnostics);
  const quality =
    (["preview", "standard", "cinematic"] as const).find((q) => q === diag.quality) ?? null;
  const jobStatus = row.status;
  const mapped: StudioVersionRow["clip_status"] =
    row.status === "done"
      ? "done"
      : row.status === "failed"
        ? "failed"
        : row.status === "rendering"
          ? "rendering"
          : "queued";
  const error = row.error ?? null;
  const changed =
    version.clip_status !== mapped ||
    (mapped === "done" && version.clip_storage_path !== (row.storage_path ?? null));
  if (!changed) return { version, jobStatus, progress: row.progress ?? null, error, quality };
  const patch = {
    clip_status: mapped,
    ...(mapped === "done" ? { clip_storage_path: row.storage_path ?? null } : {}),
    ...(row.media_probe ? { clip_media_probe: row.media_probe as Json } : {}),
    ...(error
      ? { diagnostics: { kind: "cinematic_render", quality, jobId: row.id, error } as Json }
      : {}),
  };
  await db
    .from("browser_studio_versions")
    .update(patch as never)
    .eq("id", version.id)
    .eq("workspace_id", workspaceId);
  return {
    version: {
      ...version,
      clip_status: mapped,
      clip_storage_path:
        mapped === "done"
          ? (row.storage_path ?? version.clip_storage_path)
          : version.clip_storage_path,
      clip_media_probe: row.media_probe ? asRecord(row.media_probe) : version.clip_media_probe,
    },
    jobStatus,
    progress: row.progress ?? null,
    error,
    quality,
  };
}

async function signReference(
  db: DB,
  metadata: ProjectMetadataShape,
): Promise<CinematicReferenceView | null> {
  const reference = metadata.reference;
  if (!reference?.assetId) return null;
  let storagePath = reference.storagePath ?? null;
  if (!storagePath) {
    const { data } = await db
      .from("assets")
      .select("storage_path, name, mime_type, width, height")
      .eq("id", reference.assetId)
      .maybeSingle();
    storagePath = (data?.storage_path as string | null) ?? null;
  }
  let url: string | null = null;
  if (storagePath) {
    const signed = await db.storage
      .from(CINEMATIC_REFERENCE_BUCKET)
      .createSignedUrl(storagePath, 3600);
    url = signed.data?.signedUrl ?? null;
  }
  return {
    assetId: reference.assetId,
    name: reference.name ?? "Reference image",
    url,
    analysis: reference.analysis ?? null,
    analysisModel: reference.analysisModel ?? null,
  };
}

async function viewFromProject(
  db: DB,
  workspaceId: string,
  project: StudioProjectRow,
): Promise<CinematicSceneView | null> {
  const bundle = await getStudioProject(db, workspaceId, project.id);
  if (!bundle?.currentVersion) return null;
  const parsed = safeParseCinematicSceneSpec(bundle.currentVersion.data);
  if (!parsed.ok) {
    throw new CinematicSceneError(
      `The saved cinematic scene is invalid (${parsed.error}). Regenerate it from the studio.`,
    );
  }
  const spec = parsed.spec;
  const metadata = projectMetadata(bundle.project);
  const synced = await syncClipState(db, workspaceId, bundle.currentVersion);
  const version = synced.version;
  let clipUrl: string | null = null;
  if (version.clip_status === "done" && version.clip_storage_path) {
    clipUrl = await getStudioSignedUrl(db, CINEMATIC_BUCKET, version.clip_storage_path, 3600);
  }
  const reference = await signReference(db, metadata);
  return {
    id: bundle.project.id,
    name: bundle.project.name,
    prompt: metadata.prompt ?? bundle.project.brief ?? "",
    spec,
    versionId: version.id,
    versionNumber: version.version_number,
    versionLabel: version.label,
    source: version.source,
    updatedAt: bundle.project.updated_at,
    createdAt: bundle.project.created_at,
    reference,
    generation: metadata.generation ?? null,
    clip: {
      status: version.clip_status,
      jobId: version.render_job_id,
      storagePath: version.clip_storage_path,
      url: clipUrl,
      quality: synced.quality ?? spec.quality,
      progress: synced.progress,
      error: synced.error,
    },
    previewUrl: `/api/cinematic-scenes/${bundle.project.id}/preview?rev=${version.id}`,
    templateName: templateName(spec),
    qualityWarnings: cinematicQualityWarnings(spec),
  };
}

export async function listCinematicScenes(
  db: DB,
  workspaceId: string,
  limit = 20,
): Promise<CinematicSceneView[]> {
  const { data, error } = await db
    .from("browser_studio_projects")
    .select(PROJECT_COLUMNS)
    .eq("workspace_id", workspaceId)
    .eq("kind", CINEMATIC_SCENE_KIND)
    .neq("status", "archived")
    .order("updated_at", { ascending: false })
    .limit(Math.max(1, Math.min(limit, 40)));
  if (error) throw new CinematicSceneError(`Could not list cinematic scenes: ${error.message}`);
  const views: CinematicSceneView[] = [];
  for (const row of data ?? []) {
    const project = row as unknown as StudioProjectRow;
    try {
      const view = await viewFromProject(db, workspaceId, project);
      if (view) views.push(view);
    } catch (viewError) {
      console.error("[cinematic-scene] could not load scene", project.id, viewError);
    }
  }
  return views;
}

export async function getCinematicSceneView(
  db: DB,
  workspaceId: string,
  sceneId: string,
): Promise<CinematicSceneView | null> {
  if (!UUID.test(sceneId)) return null;
  const { data, error } = await db
    .from("browser_studio_projects")
    .select(PROJECT_COLUMNS)
    .eq("id", sceneId)
    .eq("workspace_id", workspaceId)
    .eq("kind", CINEMATIC_SCENE_KIND)
    .maybeSingle();
  if (error) throw new CinematicSceneError(`Could not load the cinematic scene: ${error.message}`);
  if (!data) return null;
  return viewFromProject(db, workspaceId, data as unknown as StudioProjectRow);
}

export interface GenerateCinematicSceneInput {
  workspaceId: string;
  userId: string;
  name?: string;
  prompt: string;
  templateChoice: "auto" | CinematicTemplateId;
  orientation: CinematicOrientation;
  quality: CinematicQuality;
  durationSeconds: number;
  shotCount: number;
  referenceFile?: { bytes: Uint8Array; name: string; mimeType: string } | null;
}

export async function generateCinematicScene(
  db: DB,
  input: GenerateCinematicSceneInput,
): Promise<CinematicSceneView> {
  const prompt = input.prompt.trim().slice(0, MAX_PROMPT);
  const referenceFile = input.referenceFile;
  if (!prompt && !referenceFile) {
    throw new CinematicSceneError("Describe the scene or upload a reference image first.");
  }
  if (input.templateChoice !== "auto" && !CINEMATIC_TEMPLATE_IDS.includes(input.templateChoice)) {
    throw new CinematicSceneError("Choose a valid cinematic template.");
  }
  if (!CINEMATIC_QUALITY_PRESETS[input.quality])
    throw new CinematicSceneError("Choose a valid render quality.");
  if (referenceFile) {
    if (referenceFile.bytes.length > MAX_REFERENCE_BYTES) {
      throw new CinematicSceneError(
        "The reference image is too large. Upload an image under 6 MB.",
      );
    }
    if (!/^image\/(png|jpeg|webp)$/i.test(referenceFile.mimeType)) {
      throw new CinematicSceneError("The reference image must be a PNG, JPEG or WebP file.");
    }
  }

  let referenceAnalysis: ReferenceAnalysisResult | null = null;
  if (referenceFile) {
    referenceAnalysis = await analyzeReferenceImage(db, input.workspaceId, {
      base64: Buffer.from(referenceFile.bytes).toString("base64"),
      mimeType: referenceFile.mimeType,
      prompt,
    });
  }
  const plan = await generateCinematicScenePlan(db, input.workspaceId, {
    prompt,
    reference: referenceAnalysis?.analysis ?? null,
    templateChoice: input.templateChoice,
    orientation: input.orientation,
    quality: input.quality,
    durationSeconds: input.durationSeconds,
    shotCount: input.shotCount,
    name: input.name,
  });
  const spec = plan.spec;
  // Validate and compile before any rows are written, so a bad spec never
  // leaves an unusable project behind.
  const compiled = compileCinematicScene(spec, { quality: spec.quality });

  // Persist the reference image through the existing asset management path.
  let referenceMetadata: ProjectMetadataShape["reference"] | undefined;
  if (referenceFile) {
    const uploaded = await uploadImageAsset(db, {
      workspaceId: input.workspaceId,
      name: `Cinematic reference — ${referenceFile.name}`.slice(0, 200),
      bytes: referenceFile.bytes,
      declaredMimeType: referenceFile.mimeType,
    });
    let storagePath: string | null = null;
    try {
      const { data } = await db
        .from("assets")
        .select("storage_path")
        .eq("id", uploaded.id)
        .maybeSingle();
      storagePath = (data?.storage_path as string | null) ?? null;
    } catch {
      storagePath = null;
    }
    referenceMetadata = {
      assetId: uploaded.id,
      name: referenceFile.name.slice(0, 200),
      storagePath,
      mimeType: uploaded.mimeType,
      width: uploaded.width,
      height: uploaded.height,
      ...(referenceAnalysis?.analysis ? { analysis: referenceAnalysis.analysis } : {}),
      ...(referenceAnalysis
        ? { analysisProvider: referenceAnalysis.provider, analysisModel: referenceAnalysis.model }
        : {}),
    };
  }

  const generation = summarizeGeneration(plan, referenceAnalysis);
  const projectName = (input.name?.trim() || spec.title).slice(0, 120) || "Cinematic scene";
  const description = (spec.subtitle || prompt || "A cinematic 3D scene").slice(0, 1000);
  const metadata: ProjectMetadataShape = {
    studio: "cinematic-scene",
    engine: compiled.engineId,
    prompt,
    templateChoice: plan.requestedTemplate,
    ...(referenceMetadata ? { reference: referenceMetadata } : {}),
    generation,
  };
  const { data: projectRow, error: projectError } = await db
    .from("browser_studio_projects")
    .insert({
      workspace_id: input.workspaceId,
      name: projectName,
      description,
      brief: prompt.slice(0, 2000),
      kind: CINEMATIC_SCENE_KIND,
      template_id: spec.template,
      control_mode: "manual",
      status: "draft",
      metadata: metadata as unknown as Json,
      created_by: input.userId,
    })
    .select("id")
    .single();
  if (projectError || !projectRow) {
    throw new CinematicSceneError(
      `Could not create the cinematic scene: ${projectError?.message ?? "unknown error"}`,
    );
  }
  const projectId = String(projectRow.id);
  const standard = standardVersionSize(spec.orientation);
  try {
    await createStudioVersion(db, {
      workspaceId: input.workspaceId,
      userId: input.userId,
      projectId,
      files: compiled.files,
      label: "Generated scene",
      source: "ai",
      title: spec.title,
      subtitle: spec.subtitle,
      packages: compiled.packages,
      data: spec as unknown as Record<string, unknown>,
      durationSeconds: cinematicSceneDurationSeconds(spec),
      width: standard.width,
      height: standard.height,
      fps: standard.fps,
      queuePreview: false,
    });
  } catch (error) {
    // Do not leave an empty project if version creation/validation fails.
    await db
      .from("browser_studio_projects")
      .delete()
      .eq("id", projectId)
      .eq("workspace_id", input.workspaceId);
    throw error;
  }
  const view = await getCinematicSceneView(db, input.workspaceId, projectId);
  if (!view)
    throw new CinematicSceneError("The cinematic scene was created but could not be loaded.");
  return view;
}

export interface UpdateCinematicSceneInput {
  workspaceId: string;
  userId: string;
  sceneId: string;
  spec: unknown;
  /** Optional project name override. */
  name?: string;
}

async function loadOwnedProject(
  db: DB,
  workspaceId: string,
  sceneId: string,
): Promise<{ project: StudioProjectRow; version: StudioVersionRow }> {
  if (!UUID.test(sceneId)) throw new CinematicSceneError("That cinematic scene is invalid.");
  const bundle = await getStudioProject(db, workspaceId, sceneId);
  if (!bundle || bundle.project.kind !== CINEMATIC_SCENE_KIND) {
    throw new CinematicSceneError("That cinematic scene no longer exists.");
  }
  if (!bundle.currentVersion)
    throw new CinematicSceneError("The cinematic scene has no saved version. Generate it again.");
  return { project: bundle.project, version: bundle.currentVersion };
}

async function saveSpecVersion(
  db: DB,
  input: {
    workspaceId: string;
    userId: string;
    project: StudioProjectRow;
    parentVersion: StudioVersionRow;
    spec: CinematicSceneSpec;
    label: string;
    source: "manual" | "ai";
    prompt?: string;
    projectName?: string;
  },
): Promise<StudioVersionRow> {
  const compiled = compileCinematicScene(input.spec, { quality: input.spec.quality });
  const standard = standardVersionSize(input.spec.orientation);
  const duration = cinematicSceneDurationSeconds(input.spec);
  const version = await createStudioVersion(db, {
    workspaceId: input.workspaceId,
    userId: input.userId,
    projectId: input.project.id,
    parentVersionId: input.parentVersion.id,
    files: compiled.files,
    label: input.label,
    source: input.source,
    title: input.spec.title,
    subtitle: input.spec.subtitle,
    packages: compiled.packages,
    data: input.spec as unknown as Record<string, unknown>,
    durationSeconds: duration,
    width: standard.width,
    height: standard.height,
    fps: standard.fps,
    queuePreview: false,
  });
  const metadata = projectMetadata(input.project);
  const nextMetadata: ProjectMetadataShape = {
    ...metadata,
    studio: "cinematic-scene",
    engine: compiled.engineId,
    ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
  };
  const { error } = await db
    .from("browser_studio_projects")
    .update({
      name: (input.projectName?.trim() || input.spec.title).slice(0, 120) || input.project.name,
      description: (input.spec.subtitle || input.project.description || "").slice(0, 1000),
      template_id: input.spec.template,
      status: "draft",
      metadata: nextMetadata as unknown as Json,
    })
    .eq("id", input.project.id)
    .eq("workspace_id", input.workspaceId);
  if (error)
    throw new CinematicSceneError(`Could not update the cinematic scene: ${error.message}`);
  return version;
}

/** Saves edited camera/look/text/shot settings as a new immutable version. */
export async function updateCinematicScene(
  db: DB,
  input: UpdateCinematicSceneInput,
): Promise<CinematicSceneView> {
  const { project, version } = await loadOwnedProject(db, input.workspaceId, input.sceneId);
  const parsed = safeParseCinematicSceneSpec(input.spec);
  if (!parsed.ok) throw new CinematicSceneError(parsed.error);
  const spec = parsed.spec;
  const current = specFromVersion(version);
  const changed = !current || JSON.stringify(current) !== JSON.stringify(spec);
  if (changed) {
    await saveSpecVersion(db, {
      workspaceId: input.workspaceId,
      userId: input.userId,
      project,
      parentVersion: version,
      spec,
      label: "Studio edits",
      source: "manual",
      projectName: input.name,
    });
  }
  const view = await getCinematicSceneView(db, input.workspaceId, input.sceneId);
  if (!view)
    throw new CinematicSceneError("The cinematic scene was saved but could not be loaded.");
  return view;
}

export interface QueueCinematicRenderInput {
  workspaceId: string;
  userId: string;
  sceneId: string;
  spec: unknown;
  quality: CinematicQuality;
}

/** Saves the current spec (if needed), compiles at the chosen quality and queues the browser render job. */
export async function queueCinematicSceneRender(
  db: DB,
  input: QueueCinematicRenderInput,
): Promise<CinematicSceneView> {
  const { project, version } = await loadOwnedProject(db, input.workspaceId, input.sceneId);
  if (!CINEMATIC_QUALITY_PRESETS[input.quality])
    throw new CinematicSceneError("Choose a valid render quality.");
  const parsed = safeParseCinematicSceneSpec(input.spec);
  if (!parsed.ok) throw new CinematicSceneError(parsed.error);
  const spec = parsed.spec;
  const duration = cinematicSceneDurationSeconds(spec);
  const qualityPreset = CINEMATIC_QUALITY_PRESETS[input.quality];
  if (duration > qualityPreset.maxDurationSeconds) {
    throw new CinematicSceneError(
      `${qualityPreset.label} quality supports up to ${qualityPreset.maxDurationSeconds}s per clip in this shared-CPU studio. Your scene is ${duration}s — shorten the shots or use Preview quality.`,
    );
  }
  // A render for the current version may still be running.
  const current = specFromVersion(version);
  const sameSpec =
    current &&
    JSON.stringify({ ...current, quality: input.quality }) ===
      JSON.stringify({ ...spec, quality: input.quality });
  const synced = await syncClipState(db, input.workspaceId, version);
  if (
    sameSpec &&
    (synced.version.clip_status === "queued" || synced.version.clip_status === "rendering")
  ) {
    throw new CinematicSceneError(
      "This version is already rendering. Wait for it to finish before queuing another render.",
    );
  }
  const effective: CinematicSceneSpec = { ...spec, quality: input.quality };
  const compiled = compileCinematicScene(effective, { quality: input.quality });
  let targetVersion = synced.version;
  if (!sameSpec) {
    targetVersion = await saveSpecVersion(db, {
      workspaceId: input.workspaceId,
      userId: input.userId,
      project,
      parentVersion: version,
      spec: effective,
      label: `Render • ${qualityPreset.label}`,
      source: "manual",
    });
  }
  const job = await createBrowserJob(db, {
    workspaceId: input.workspaceId,
    html: compiled.html,
    width: compiled.width,
    height: compiled.height,
    fps: compiled.fps,
    durationInFrames: compiled.frameCount,
  });
  const diagnostics = {
    kind: "cinematic_render",
    quality: input.quality,
    jobId: job.id,
    width: compiled.width,
    height: compiled.height,
    fps: compiled.fps,
    frames: compiled.frameCount,
    renderScale: compiled.output.renderScale,
    queuedAt: new Date().toISOString(),
  };
  const { error } = await db
    .from("browser_studio_versions")
    .update({
      render_job_id: job.id,
      clip_status: "queued",
      clip_storage_path: null,
      clip_media_probe: null,
      diagnostics: diagnostics as unknown as Json,
    })
    .eq("id", targetVersion.id)
    .eq("workspace_id", input.workspaceId);
  if (error)
    throw new CinematicSceneError(
      `The render was queued but could not be recorded: ${error.message}`,
    );
  const view = await getCinematicSceneView(db, input.workspaceId, input.sceneId);
  if (!view)
    throw new CinematicSceneError("The render was queued but the scene could not be loaded.");
  return view;
}

export interface SendToProductionInput {
  workspaceId: string;
  userId: string;
  sceneId: string;
}

/**
 * Sends a rendered cinematic clip into the existing production/composition
 * workflow. Reuses the Browser Studio → Autopilot hand-off: the saved version
 * becomes scene 1 of a normal production run where the AI Director plans the
 * remaining scene, narration, music, subtitles and FFmpeg final mix.
 */
export async function sendCinematicSceneToProduction(
  db: DB,
  input: SendToProductionInput,
): Promise<{ runId: string; productionProjectId: string; versionId: string }> {
  const { project, version } = await loadOwnedProject(db, input.workspaceId, input.sceneId);
  const synced = await syncClipState(db, input.workspaceId, version);
  if (synced.version.clip_status !== "done" || !synced.version.clip_storage_path) {
    throw new CinematicSceneError(
      "Render the current scene version to a final clip first, then send it to production. The clip becomes the visual scene that Autopilot wraps with narration, music and subtitles.",
    );
  }
  const result = await handoffStudioProjectToProduction(db, {
    workspaceId: input.workspaceId,
    userId: input.userId,
    projectId: project.id,
    versionId: synced.version.id,
    budget: { maxCostUsd: 50, allowUnknownCosts: true },
    // Keep narration, subtitles and the existing procedural music bed in the
    // hand-off so the cinematic scene becomes a complete scored production.
    includeMusic: true,
    // The clip was already rendered and probed through the browser renderer;
    // skip the separate multi-frame studio inspection so hand-off stays quick.
    inspect: false,
  });
  return {
    runId: result.runId,
    productionProjectId: result.productionProjectId,
    versionId: synced.version.id,
  };
}

/** Live-preview HTML for the studio iframe (always low resolution, never a saved render). */
export async function getCinematicPreviewHtml(
  db: DB,
  workspaceId: string,
  sceneId: string,
): Promise<{ html: string; versionId: string } | null> {
  if (!UUID.test(sceneId)) return null;
  const bundle = await getStudioProject(db, workspaceId, sceneId);
  if (!bundle || bundle.project.kind !== CINEMATIC_SCENE_KIND || !bundle.currentVersion)
    return null;
  const spec = specFromVersion(bundle.currentVersion);
  if (!spec) return null;
  const built = buildCinematicPreviewHtml(spec);
  return { html: built.html, versionId: bundle.currentVersion.id };
}

/** Minimal wrapper around the existing browser job insert (keeps provider/engine wiring explicit). */
async function createBrowserJob(
  db: DB,
  input: {
    workspaceId: string;
    html: string;
    width: number;
    height: number;
    fps: number;
    durationInFrames: number;
  },
): Promise<{ id: string }> {
  const { createBrowserRenderJob } = await import("@/lib/browser-render/service");
  const job = await createBrowserRenderJob(db, {
    workspaceId: input.workspaceId,
    sceneHtml: input.html,
    width: input.width,
    height: input.height,
    fps: input.fps,
    durationInFrames: input.durationInFrames,
    engine: "browser_scene",
  });
  return { id: job.id };
}

/** @internal exposed for tests/tools that need the canonical scene spec parser. */
export { parseCinematicSceneSpec };
