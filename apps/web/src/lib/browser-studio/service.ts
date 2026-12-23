import "server-only";

import { randomUUID } from "node:crypto";
import { createBrowserRenderJob } from "@/lib/browser-render/service";
import { getBrowserRenderJobRows } from "@/lib/production/browser-jobs";
import type { DB } from "@/lib/video/service";
import { buildBrowserStudioHtml, type BrowserStudioSpec, type StudioPackage } from "./html";
import { getBrowserStudioTemplate, BROWSER_STUDIO_TEMPLATES } from "./templates";
import {
  BrowserStudioError,
  type StudioControlMode,
  type StudioDiagnostics,
  type StudioProjectBundle,
  type StudioAgentRunRow,
  type StudioProjectRow,
  type StudioVersionRow,
  sanitizeJsonValue,
  sanitizeStudioText,
} from "./types";

export { sanitizeStudioText } from "./types";

const PREVIEW_TIMEOUT_MS = clampInt(
  process.env.STUDIO_PREVIEW_TIMEOUT_MS,
  120_000,
  15_000,
  600_000,
);
const CLIP_TIMEOUT_MS = clampInt(process.env.STUDIO_CLIP_TIMEOUT_MS, 600_000, 30_000, 1_800_000);
const INSPECTION_TIMEOUT_MS = clampInt(
  process.env.STUDIO_INSPECTION_TIMEOUT_MS,
  180_000,
  20_000,
  900_000,
);
const DEFAULT_WIDTH = 1920;
const DEFAULT_HEIGHT = 1080;
const DEFAULT_FPS = 30;

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function clampNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function asStudioFiles(value: unknown): { html: string; css: string; js: string } {
  const record = asRecord(value);
  return {
    html: typeof record.html === "string" ? record.html : "",
    css: typeof record.css === "string" ? record.css : "",
    js: typeof record.js === "string" ? record.js : "",
  };
}

function asStudioPackages(value: unknown): StudioPackage[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is StudioPackage =>
      item === "gsap" ||
      item === "three" ||
      item === "react" ||
      item === "pixi" ||
      item === "anime",
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toProject(row: Record<string, unknown>): StudioProjectRow {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    name: String(row.name ?? "Untitled scene"),
    description: String(row.description ?? ""),
    brief: String(row.brief ?? ""),
    kind: String(row.kind ?? "custom"),
    template_id: row.template_id == null ? null : String(row.template_id),
    control_mode: row.control_mode === "manual" ? "manual" : "ai",
    status: row.status === "ready" ? "ready" : row.status === "archived" ? "archived" : "draft",
    current_version_id: row.current_version_id == null ? null : String(row.current_version_id),
    metadata: asRecord(row.metadata),
    created_by: row.created_by == null ? null : String(row.created_by),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function toVersion(row: Record<string, unknown>): StudioVersionRow {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    workspace_id: String(row.workspace_id),
    version_number: Number(row.version_number ?? 1),
    label: String(row.label ?? ""),
    source: (row.source as StudioVersionRow["source"]) ?? "manual",
    parent_version_id: row.parent_version_id == null ? null : String(row.parent_version_id),
    title: String(row.title ?? ""),
    subtitle: String(row.subtitle ?? ""),
    files: asStudioFiles(row.files),
    packages: asStudioPackages(row.packages),
    data: asRecord(row.data),
    width: Number(row.width ?? DEFAULT_WIDTH),
    height: Number(row.height ?? DEFAULT_HEIGHT),
    fps: Number(row.fps ?? DEFAULT_FPS),
    duration_seconds: Number(row.duration_seconds ?? 6),
    frame_count: Number(row.frame_count ?? 180),
    preview_job_id: row.preview_job_id == null ? null : String(row.preview_job_id),
    preview_storage_path:
      row.preview_storage_path == null ? null : String(row.preview_storage_path),
    preview_status: (row.preview_status as StudioVersionRow["preview_status"]) ?? "none",
    diagnostics: row.diagnostics ? (asRecord(row.diagnostics) as StudioDiagnostics) : null,
    inspected_at: row.inspected_at == null ? null : String(row.inspected_at),
    render_job_id: row.render_job_id == null ? null : String(row.render_job_id),
    clip_storage_path: row.clip_storage_path == null ? null : String(row.clip_storage_path),
    clip_status: (row.clip_status as StudioVersionRow["clip_status"]) ?? "none",
    clip_media_probe: row.clip_media_probe ? asRecord(row.clip_media_probe) : null,
    created_by: row.created_by == null ? null : String(row.created_by),
    created_at: String(row.created_at),
  };
}

const VERSION_COLUMNS =
  "id, project_id, workspace_id, version_number, label, source, parent_version_id, title, subtitle, files, packages, data, width, height, fps, duration_seconds, frame_count, preview_job_id, preview_storage_path, preview_status, diagnostics, inspected_at, render_job_id, clip_storage_path, clip_status, clip_media_probe, created_by, created_at";

const PROJECT_COLUMNS =
  "id, workspace_id, name, description, brief, kind, template_id, control_mode, status, current_version_id, metadata, created_by, created_at, updated_at";

export function studioSpecForVersion(
  project: Pick<StudioProjectRow, "name">,
  version: Pick<
    StudioVersionRow,
    "title" | "subtitle" | "duration_seconds" | "width" | "height" | "fps" | "packages" | "data"
  >,
  overrides: Partial<{
    durationSeconds: number;
    width: number;
    height: number;
    fps: number;
    preview: boolean;
    title: string;
    subtitle: string;
  }> = {},
): BrowserStudioSpec {
  return {
    title: overrides.title ?? (version.title || project.name),
    subtitle: overrides.subtitle ?? version.subtitle ?? "",
    durationSeconds: overrides.durationSeconds ?? Number(version.duration_seconds),
    width: overrides.width ?? Number(version.width),
    height: overrides.height ?? Number(version.height),
    fps: overrides.fps ?? Number(version.fps),
    packages: version.packages as StudioPackage[],
    preview: overrides.preview === true,
    data: asRecord(version.data),
  };
}

export function buildHtmlForStudioVersion(
  project: Pick<StudioProjectRow, "name">,
  version: Pick<
    StudioVersionRow,
    | "title"
    | "subtitle"
    | "duration_seconds"
    | "width"
    | "height"
    | "fps"
    | "packages"
    | "data"
    | "files"
  >,
  overrides: Partial<{
    durationSeconds: number;
    width: number;
    height: number;
    fps: number;
    preview: boolean;
    title: string;
    subtitle: string;
  }> = {},
): { html: string; htmlBytes: number; spec: BrowserStudioSpec; packages: StudioPackage[] } {
  const spec = studioSpecForVersion(project, version, overrides);
  const built = buildBrowserStudioHtml({ files: version.files, spec });
  return { html: built.html, htmlBytes: built.htmlBytes, spec, packages: built.packages };
}

// ─── Reads ───────────────────────────────────────────────────────────────────

export function studioTemplates() {
  return BROWSER_STUDIO_TEMPLATES;
}

export async function listStudioProjects(db: DB, workspaceId: string): Promise<StudioProjectRow[]> {
  const { data, error } = await db
    .from("browser_studio_projects")
    .select(PROJECT_COLUMNS)
    .eq("workspace_id", workspaceId)
    // Cinematic Scene Studio projects reuse these tables but are listed in
    // their own studio (/cinematic), not in AI Browser Studio.
    .neq("kind", "cinematic-scene")
    .neq("status", "archived")
    .order("updated_at", { ascending: false })
    .limit(100);
  if (error)
    throw new BrowserStudioError(`Could not list Browser Studio projects: ${error.message}`);
  return (data ?? []).map((row) => toProject(row as unknown as Record<string, unknown>));
}

export async function getStudioProject(
  db: DB,
  workspaceId: string,
  projectId: string,
): Promise<StudioProjectBundle | null> {
  const { data: projectRow, error } = await db
    .from("browser_studio_projects")
    .select(PROJECT_COLUMNS)
    .eq("id", projectId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error)
    throw new BrowserStudioError(`Could not load Browser Studio project: ${error.message}`);
  if (!projectRow) return null;
  const project = toProject(projectRow as unknown as Record<string, unknown>);
  const { data: versionRows, error: versionError } = await db
    .from("browser_studio_versions")
    .select(VERSION_COLUMNS)
    .eq("project_id", projectId)
    .eq("workspace_id", workspaceId)
    .order("version_number", { ascending: false });
  if (versionError) {
    throw new BrowserStudioError(`Could not load Browser Studio versions: ${versionError.message}`);
  }
  const versions = (versionRows ?? []).map((row) =>
    toVersion(row as unknown as Record<string, unknown>),
  );
  const currentVersion =
    versions.find((v) => v.id === project.current_version_id) ?? versions[0] ?? null;
  return { project, versions, currentVersion };
}

export async function getStudioVersion(
  db: DB,
  workspaceId: string,
  versionId: string,
): Promise<{ project: StudioProjectRow; version: StudioVersionRow } | null> {
  const { data, error } = await db
    .from("browser_studio_versions")
    .select(VERSION_COLUMNS)
    .eq("id", versionId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error)
    throw new BrowserStudioError(`Could not load Browser Studio version: ${error.message}`);
  if (!data) return null;
  const version = toVersion(data as unknown as Record<string, unknown>);
  const { data: projectRow, error: projectError } = await db
    .from("browser_studio_projects")
    .select(PROJECT_COLUMNS)
    .eq("id", version.project_id)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (projectError || !projectRow) {
    if (projectError)
      throw new BrowserStudioError(
        `Could not load Browser Studio project: ${projectError.message}`,
      );
    return null;
  }
  return { project: toProject(projectRow as unknown as Record<string, unknown>), version };
}

export async function getStudioProjectVersionHtml(
  db: DB,
  input: {
    workspaceId: string;
    projectId?: string;
    versionId?: string;
    durationSeconds?: number;
    width?: number;
    height?: number;
    fps?: number;
    title?: string;
    subtitle?: string;
  },
): Promise<{
  project: StudioProjectRow;
  version: StudioVersionRow;
  html: string;
  htmlBytes: number;
  spec: BrowserStudioSpec;
  packages: StudioPackage[];
} | null> {
  let version: StudioVersionRow | null = null;
  let project: StudioProjectRow | null = null;
  if (input.versionId) {
    const found = await getStudioVersion(db, input.workspaceId, input.versionId);
    if (!found) return null;
    project = found.project;
    version = found.version;
    if (input.projectId && found.version.project_id !== input.projectId) {
      throw new BrowserStudioError(
        "The Browser Studio version does not belong to the requested project.",
        false,
        "version_project_mismatch",
      );
    }
  } else if (input.projectId) {
    const bundle = await getStudioProject(db, input.workspaceId, input.projectId);
    if (!bundle) return null;
    project = bundle.project;
    version = bundle.currentVersion;
    if (!version)
      throw new BrowserStudioError(
        "The Browser Studio project has no saved versions.",
        false,
        "no_version",
      );
  } else {
    return null;
  }
  if (!project || !version) return null;
  const built = buildHtmlForStudioVersion(project, version, {
    ...(input.durationSeconds !== undefined ? { durationSeconds: input.durationSeconds } : {}),
    ...(input.width !== undefined ? { width: input.width } : {}),
    ...(input.height !== undefined ? { height: input.height } : {}),
    ...(input.fps !== undefined ? { fps: input.fps } : {}),
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.subtitle !== undefined ? { subtitle: input.subtitle } : {}),
  });
  return {
    project,
    version,
    html: built.html,
    htmlBytes: built.htmlBytes,
    spec: built.spec,
    packages: built.packages,
  };
}

export async function listLatestAgentRuns(
  db: DB,
  workspaceId: string,
  projectId: string,
  limit = 10,
): Promise<StudioAgentRunRow[]> {
  const { data, error } = await db
    .from("browser_studio_agent_runs")
    .select(
      "id, project_id, workspace_id, version_id, mode, status, prompt, report, model, provider, attempts, usage, cost_usd, error, created_at, finished_at",
    )
    .eq("workspace_id", workspaceId)
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new BrowserStudioError(`Could not load agent runs: ${error.message}`);
  return (data ?? []).map((row) => ({
    ...(row as unknown as StudioAgentRunRow),
    usage: Array.isArray((row as unknown as { usage?: unknown }).usage)
      ? (row as unknown as { usage: unknown[] }).usage
      : [],
  }));
}

// ─── Browser job helpers ─────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitForBrowserJob(
  db: DB,
  jobId: string,
  timeoutMs: number,
): Promise<{
  status: string;
  storagePath: string | null;
  error: string | null;
  mediaProbe: Record<string, unknown>;
  progress: number;
}> {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = "queued";
  while (Date.now() < deadline) {
    const rows = await getBrowserRenderJobRows(db, [jobId]);
    const row = rows[0];
    if (row) {
      lastStatus = row.status;
      if (row.status === "done") {
        return {
          status: "done",
          storagePath: row.storage_path,
          error: null,
          mediaProbe: asRecord(row.media_probe),
          progress: 1,
        };
      }
      if (row.status === "failed") {
        throw new BrowserStudioError(
          row.error || "The browser job failed without an error message.",
          false,
          "browser_job_failed",
        );
      }
    }
    await sleep(500);
  }
  throw new BrowserStudioError(
    `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for the browser job (last status: ${lastStatus}). Check that the browser-renderer worker is running and not blocked by a long queue.`,
    true,
    "browser_job_timeout",
  );
}

export async function queueStudioPreview(
  db: DB,
  input: { workspaceId: string; versionId: string; timeoutMs?: number; wait?: boolean },
): Promise<{
  jobId: string;
  status: string;
  diagnostics: StudioDiagnostics | null;
  storagePath: string | null;
  version: StudioVersionRow | null;
}> {
  const found = await getStudioVersion(db, input.workspaceId, input.versionId);
  if (!found)
    throw new BrowserStudioError("Browser Studio version not found.", false, "version_not_found");
  const { project, version } = found;
  const built = buildHtmlForStudioVersion(project, version, { preview: false });
  const job = await createBrowserRenderJob(db, {
    workspaceId: input.workspaceId,
    sceneHtml: built.html,
    width: built.spec.width,
    height: built.spec.height,
    fps: built.spec.fps,
    durationInFrames: Math.max(1, Math.round(built.spec.durationSeconds * built.spec.fps)),
    engine: "studio_preview",
  });
  await db
    .from("browser_studio_versions")
    .update({
      preview_job_id: job.id,
      preview_status: "queued",
      diagnostics: null,
      preview_storage_path: null,
    })
    .eq("id", version.id)
    .eq("workspace_id", input.workspaceId);
  if (input.wait === false) {
    return {
      jobId: job.id,
      status: "queued",
      diagnostics: null,
      storagePath: null,
      version: { ...version, preview_job_id: job.id, preview_status: "queued" },
    };
  }
  const completed = await waitForBrowserJob(db, job.id, input.timeoutMs ?? PREVIEW_TIMEOUT_MS);
  const diagnostics: StudioDiagnostics = {
    ...completed.mediaProbe,
    jobId: job.id,
    ...(completed.storagePath ? { storagePath: completed.storagePath } : {}),
  };
  const updated = await db
    .from("browser_studio_versions")
    .update({
      preview_job_id: job.id,
      preview_status: "done",
      preview_storage_path: completed.storagePath ?? null,
      diagnostics: sanitizeJsonValue(
        diagnostics,
      ) as unknown as import("@/lib/supabase/database.types").Json,
      inspected_at: new Date().toISOString(),
    })
    .eq("id", version.id)
    .eq("workspace_id", input.workspaceId)
    .select(VERSION_COLUMNS)
    .maybeSingle();
  const fresh = updated.data
    ? toVersion(updated.data as unknown as Record<string, unknown>)
    : {
        ...version,
        preview_job_id: job.id,
        preview_status: "done" as const,
        preview_storage_path: completed.storagePath,
        diagnostics,
        inspected_at: new Date().toISOString(),
      };
  return {
    jobId: job.id,
    status: "done",
    diagnostics,
    storagePath: completed.storagePath,
    version: fresh,
  };
}

/**
 * Wave 1.3 multi-frame inspection: samples the scene at opening, early,
 * midpoint, late and closing frames and stores per-frame PNGs + DOM/image
 * diagnostics (blank/frozen, text overflow, motion progression, defects).
 */
export async function queueStudioInspection(
  db: DB,
  input: { workspaceId: string; versionId: string; timeoutMs?: number; wait?: boolean },
): Promise<{
  jobId: string;
  status: string;
  diagnostics: StudioDiagnostics | null;
  storagePath: string | null;
  version: StudioVersionRow | null;
}> {
  const found = await getStudioVersion(db, input.workspaceId, input.versionId);
  if (!found)
    throw new BrowserStudioError("Browser Studio version not found.", false, "version_not_found");
  const { project, version } = found;
  const built = buildHtmlForStudioVersion(project, version, { preview: false });
  const job = await createBrowserRenderJob(db, {
    workspaceId: input.workspaceId,
    sceneHtml: built.html,
    width: built.spec.width,
    height: built.spec.height,
    fps: built.spec.fps,
    durationInFrames: Math.max(1, Math.round(built.spec.durationSeconds * built.spec.fps)),
    engine: "studio_inspect",
  });
  await db
    .from("browser_studio_versions")
    .update({
      preview_job_id: job.id,
      preview_status: "queued",
      diagnostics: null,
      preview_storage_path: null,
    })
    .eq("id", version.id)
    .eq("workspace_id", input.workspaceId);
  if (input.wait === false) {
    return {
      jobId: job.id,
      status: "queued",
      diagnostics: null,
      storagePath: null,
      version: { ...version, preview_job_id: job.id, preview_status: "queued" },
    };
  }
  const completed = await waitForBrowserJob(db, job.id, input.timeoutMs ?? INSPECTION_TIMEOUT_MS);
  const storagePaths = (
    (completed.mediaProbe.frames as Array<Record<string, unknown>> | undefined) ?? []
  )
    .map((frame) => (typeof frame.storagePath === "string" ? frame.storagePath : null))
    .filter((value): value is string => Boolean(value));
  const diagnostics: StudioDiagnostics = {
    ...completed.mediaProbe,
    jobId: job.id,
    ...(completed.storagePath ? { storagePath: completed.storagePath } : {}),
    ...(storagePaths.length ? { frameStoragePaths: storagePaths } : {}),
  };
  const updated = await db
    .from("browser_studio_versions")
    .update({
      preview_job_id: job.id,
      preview_status: "done",
      preview_storage_path: completed.storagePath ?? null,
      diagnostics: sanitizeJsonValue(
        diagnostics,
      ) as unknown as import("@/lib/supabase/database.types").Json,
      inspected_at: new Date().toISOString(),
    })
    .eq("id", version.id)
    .eq("workspace_id", input.workspaceId)
    .select(VERSION_COLUMNS)
    .maybeSingle();
  const fresh = updated.data
    ? toVersion(updated.data as unknown as Record<string, unknown>)
    : {
        ...version,
        preview_job_id: job.id,
        preview_status: "done" as const,
        preview_storage_path: completed.storagePath,
        diagnostics,
        inspected_at: new Date().toISOString(),
      };
  return {
    jobId: job.id,
    status: "done",
    diagnostics,
    storagePath: completed.storagePath,
    version: fresh,
  };
}

/**
 * Wave 1.3: inspects a saved version with the multi-frame `studio_inspect`
 * engine in the isolated browser worker. Legacy single-frame diagnostics are
 * not reused; a fresh multi-frame inspection is queued. Completed multi-frame
 * diagnostics are returned unless `force` is set.
 */
export async function inspectStudioVersion(
  db: DB,
  input: { workspaceId: string; versionId: string; force?: boolean; timeoutMs?: number },
): Promise<{
  version: StudioVersionRow;
  diagnostics: StudioDiagnostics;
  storagePath: string | null;
  jobId: string | null;
}> {
  const found = await getStudioVersion(db, input.workspaceId, input.versionId);
  if (!found)
    throw new BrowserStudioError("Browser Studio version not found.", false, "version_not_found");
  const { version } = found;
  const existingDiagnostics = version.diagnostics as StudioDiagnostics | null;
  const existingDone =
    !input.force &&
    version.preview_status === "done" &&
    existingDiagnostics &&
    existingDiagnostics.kind === "studio_inspect" &&
    Array.isArray(existingDiagnostics.frames) &&
    existingDiagnostics.frames.length > 0;
  if (existingDone && version.preview_job_id) {
    return {
      version,
      diagnostics: existingDiagnostics,
      storagePath: version.preview_storage_path,
      jobId: version.preview_job_id,
    };
  }
  const result = await queueStudioInspection(db, {
    workspaceId: input.workspaceId,
    versionId: version.id,
    timeoutMs: input.timeoutMs ?? INSPECTION_TIMEOUT_MS,
    wait: true,
  });
  return {
    version: result.version ?? version,
    diagnostics: result.diagnostics ?? {},
    storagePath: result.storagePath,
    jobId: result.jobId,
  };
}

/** Renders a saved version into a validated H.264 browser clip. */
export async function renderStudioVersionClip(
  db: DB,
  input: { workspaceId: string; versionId: string; timeoutMs?: number; force?: boolean },
): Promise<{
  version: StudioVersionRow;
  storagePath: string;
  mediaProbe: Record<string, unknown>;
  jobId: string;
}> {
  const found = await getStudioVersion(db, input.workspaceId, input.versionId);
  if (!found)
    throw new BrowserStudioError("Browser Studio version not found.", false, "version_not_found");
  const { project, version } = found;
  if (
    !input.force &&
    version.clip_status === "done" &&
    version.clip_storage_path &&
    version.render_job_id &&
    version.clip_media_probe
  ) {
    return {
      version,
      storagePath: version.clip_storage_path,
      mediaProbe: version.clip_media_probe,
      jobId: version.render_job_id,
    };
  }
  const built = buildHtmlForStudioVersion(project, version, { preview: false });
  const frames = Math.max(1, Math.round(built.spec.durationSeconds * built.spec.fps));
  const job = await createBrowserRenderJob(db, {
    workspaceId: input.workspaceId,
    sceneHtml: built.html,
    width: built.spec.width,
    height: built.spec.height,
    fps: built.spec.fps,
    durationInFrames: frames,
    engine: "browser_scene",
  });
  await db
    .from("browser_studio_versions")
    .update({
      render_job_id: job.id,
      clip_status: "queued",
      clip_storage_path: null,
      clip_media_probe: null,
    })
    .eq("id", version.id)
    .eq("workspace_id", input.workspaceId);
  let completed;
  try {
    completed = await waitForBrowserJob(db, job.id, input.timeoutMs ?? CLIP_TIMEOUT_MS);
  } catch (error) {
    await db
      .from("browser_studio_versions")
      .update({ clip_status: "failed" })
      .eq("id", version.id)
      .eq("workspace_id", input.workspaceId);
    throw error;
  }
  const probe = completed.mediaProbe;
  const expectedDuration = frames / built.spec.fps;
  const drift = Math.abs(Number(probe.durationSeconds ?? 0) - expectedDuration);
  const valid =
    completed.status === "done" &&
    Boolean(completed.storagePath) &&
    Number(probe.videoStreams ?? 0) >= 1 &&
    Number(probe.width ?? 0) === built.spec.width &&
    Number(probe.height ?? 0) === built.spec.height &&
    Math.abs(Number(probe.fps ?? 0) - built.spec.fps) <= 0.05 &&
    drift <= Math.max(0.25, 2 / built.spec.fps);
  if (!valid) {
    await db
      .from("browser_studio_versions")
      .update({
        clip_status: "failed",
        clip_media_probe: probe as unknown as import("@/lib/supabase/database.types").Json,
      })
      .eq("id", version.id)
      .eq("workspace_id", input.workspaceId);
    throw new BrowserStudioError(
      `The rendered clip failed validation (${Number(probe.width ?? 0)}x${Number(probe.height ?? 0)}@${Number(probe.fps ?? 0)} ${Number(probe.durationSeconds ?? 0).toFixed(3)}s, expected ${built.spec.width}x${built.spec.height}@${built.spec.fps} ${expectedDuration.toFixed(3)}s).`,
      false,
      "clip_invalid",
    );
  }
  const updated = await db
    .from("browser_studio_versions")
    .update({
      render_job_id: job.id,
      clip_status: "done",
      clip_storage_path: completed.storagePath ?? null,
      clip_media_probe: probe as unknown as import("@/lib/supabase/database.types").Json,
    })
    .eq("id", version.id)
    .eq("workspace_id", input.workspaceId)
    .select(VERSION_COLUMNS)
    .maybeSingle();
  return {
    version: updated.data
      ? toVersion(updated.data as unknown as Record<string, unknown>)
      : {
          ...version,
          render_job_id: job.id,
          clip_status: "done",
          clip_storage_path: completed.storagePath,
          clip_media_probe: probe,
        },
    storagePath: completed.storagePath!,
    mediaProbe: probe,
    jobId: job.id,
  };
}

// ─── Writes ──────────────────────────────────────────────────────────────────

async function nextVersionNumber(db: DB, projectId: string): Promise<number> {
  const { data, error } = await db
    .from("browser_studio_versions")
    .select("version_number")
    .eq("project_id", projectId)
    .order("version_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new BrowserStudioError(`Could not read the latest version: ${error.message}`);
  return Number(data?.version_number ?? 0) + 1;
}

export interface CreateStudioVersionInput {
  workspaceId: string;
  userId: string;
  projectId: string;
  parentVersionId?: string | null;
  files: { html: string; css: string; js: string };
  label?: string;
  source?: StudioVersionRow["source"];
  title?: string;
  subtitle?: string;
  packages?: string[];
  data?: Record<string, unknown>;
  durationSeconds?: number;
  width?: number;
  height?: number;
  fps?: number;
  queuePreview?: boolean;
}

export async function createStudioVersion(
  db: DB,
  input: CreateStudioVersionInput,
): Promise<StudioVersionRow> {
  const bundle = await getStudioProject(db, input.workspaceId, input.projectId);
  if (!bundle)
    throw new BrowserStudioError("Browser Studio project not found.", false, "project_not_found");
  const parent = input.parentVersionId
    ? (bundle.versions.find((v) => v.id === input.parentVersionId) ?? null)
    : bundle.currentVersion;
  if (input.parentVersionId && !parent) {
    throw new BrowserStudioError(
      "The parent Browser Studio version was not found.",
      false,
      "parent_not_found",
    );
  }
  const base = parent ?? null;
  const template = bundle.project.template_id
    ? getBrowserStudioTemplate(bundle.project.template_id)
    : undefined;
  const packagesRaw = input.packages ?? base?.packages ?? template?.packages ?? [];
  const packages = asStudioPackages(packagesRaw).filter((p): p is StudioPackage =>
    ["gsap", "three", "react"].includes(p),
  );
  const durationSeconds = clampNumber(
    input.durationSeconds ?? base?.duration_seconds ?? template?.defaultDurationSeconds ?? 6,
    6,
    0.5,
    600,
  );
  const fps = clampNumber(input.fps ?? base?.fps ?? DEFAULT_FPS, DEFAULT_FPS, 1, 120);
  const width = clampInt(input.width ?? base?.width ?? DEFAULT_WIDTH, DEFAULT_WIDTH, 16, 7680);
  const height = clampInt(input.height ?? base?.height ?? DEFAULT_HEIGHT, DEFAULT_HEIGHT, 16, 4320);
  const frameCount = Math.round(durationSeconds * fps);
  const title = sanitizeStudioText(input.title ?? base?.title ?? bundle.project.name).slice(0, 200);
  const subtitle = sanitizeStudioText(input.subtitle ?? base?.subtitle ?? "").slice(0, 400);
  const data = sanitizeJsonValue(input.data ?? base?.data ?? {}) as Record<string, unknown>;
  const files = {
    html: sanitizeStudioText(String(input.files.html ?? "")),
    css: sanitizeStudioText(String(input.files.css ?? "")),
    js: sanitizeStudioText(String(input.files.js ?? "")),
  };
  // Validate via the same builder used for preview/render: controlled packages,
  // self-contained document, no external URLs, size limits.
  const built = buildBrowserStudioHtml({
    files,
    spec: {
      title,
      subtitle,
      durationSeconds,
      width,
      height,
      fps,
      packages,
      preview: false,
      data,
    },
  });
  void built;
  const versionNumber = await nextVersionNumber(db, input.projectId);
  const { data: row, error } = await db
    .from("browser_studio_versions")
    .insert({
      project_id: input.projectId,
      workspace_id: input.workspaceId,
      version_number: versionNumber,
      label: sanitizeStudioText(input.label ?? "").slice(0, 160),
      source: input.source ?? "manual",
      parent_version_id: base?.id ?? null,
      title,
      subtitle,
      files: files as unknown as import("@/lib/supabase/database.types").Json,
      packages: packages as unknown as import("@/lib/supabase/database.types").Json,
      data: data as unknown as import("@/lib/supabase/database.types").Json,
      width,
      height,
      fps,
      duration_seconds: durationSeconds,
      frame_count: frameCount,
      preview_status: "none",
      clip_status: "none",
      created_by: input.userId,
    })
    .select(VERSION_COLUMNS)
    .single();
  if (error || !row)
    throw new BrowserStudioError(
      `Could not create the Browser Studio version: ${error?.message ?? "unknown error"}`,
    );
  const version = toVersion(row as unknown as Record<string, unknown>);
  const { error: projectError } = await db
    .from("browser_studio_projects")
    .update({
      current_version_id: version.id,
      control_mode: input.source === "manual" ? "manual" : bundle.project.control_mode,
      status: "draft",
    })
    .eq("id", input.projectId)
    .eq("workspace_id", input.workspaceId);
  if (projectError)
    throw new BrowserStudioError(`Could not update the project: ${projectError.message}`);
  if (input.queuePreview !== false) {
    try {
      await queueStudioPreview(db, {
        workspaceId: input.workspaceId,
        versionId: version.id,
        wait: false,
      });
      return (await getStudioVersion(db, input.workspaceId, version.id))?.version ?? version;
    } catch (error) {
      // The version is saved; a preview queue failure must not lose the edit.
      console.error("[BrowserStudio] preview queue after version save failed:", error);
    }
  }
  return version;
}

export async function createStudioProjectFromTemplate(
  db: DB,
  input: {
    workspaceId: string;
    userId: string;
    name: string;
    templateId: string;
    brief?: string;
    description?: string;
    durationSeconds?: number;
    queuePreview?: boolean;
    /** Wave 1.4: copy overrides so a template can carry Director-authored text. */
    title?: string;
    subtitle?: string;
    data?: Record<string, string>;
  },
): Promise<{ projectId: string; versionId: string; versionNumber: number }> {
  const template = getBrowserStudioTemplate(input.templateId);
  if (!template)
    throw new BrowserStudioError(
      `Unknown Browser Studio template "${input.templateId}".`,
      false,
      "unknown_template",
    );
  const name = sanitizeStudioText(input.name).trim().slice(0, 120) || template.defaultTitle;
  const duration = clampNumber(
    input.durationSeconds ?? template.defaultDurationSeconds,
    template.defaultDurationSeconds,
    0.5,
    600,
  );
  const title = input.title?.trim().slice(0, 160) || name;
  const subtitle = input.subtitle?.trim().slice(0, 300) ?? template.defaultSubtitle;
  const data = Object.fromEntries(
    Object.entries(input.data ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  const files = template.build({
    title,
    subtitle,
    ...(Object.keys(data).length ? { data } : {}),
  });
  const templateSize = template as unknown as { width?: number; height?: number; fps?: number };
  const width = templateSize.width ?? DEFAULT_WIDTH;
  const height = templateSize.height ?? DEFAULT_HEIGHT;
  const fps = templateSize.fps ?? DEFAULT_FPS;
  // Validate before inserting.
  buildBrowserStudioHtml({
    files,
    spec: {
      title,
      subtitle,
      durationSeconds: duration,
      width,
      height,
      fps,
      packages: template.packages as StudioPackage[],
      data,
      preview: false,
    },
  });
  const { data: projectRow, error } = await db
    .from("browser_studio_projects")
    .insert({
      workspace_id: input.workspaceId,
      name,
      description: sanitizeStudioText(input.description ?? template.description).slice(0, 1000),
      brief: sanitizeStudioText(input.brief ?? template.description).slice(0, 2000),
      kind: template.category,
      template_id: template.id,
      control_mode: "ai",
      status: "draft",
      metadata: {
        createdFrom: "template",
        templateId: template.id,
      } as unknown as import("@/lib/supabase/database.types").Json,
      created_by: input.userId,
    })
    .select("id")
    .single();
  if (error || !projectRow)
    throw new BrowserStudioError(
      `Could not create the Browser Studio project: ${error?.message ?? "unknown error"}`,
    );
  const projectId = String(projectRow.id);
  const version = await createStudioVersion(db, {
    workspaceId: input.workspaceId,
    userId: input.userId,
    projectId,
    files,
    label: `Template: ${template.name}`,
    source: "template",
    title,
    subtitle,
    packages: template.packages,
    durationSeconds: duration,
    width,
    height,
    fps,
    queuePreview: input.queuePreview !== false,
  });
  return { projectId, versionId: version.id, versionNumber: version.version_number };
}

export async function createFreshStudioProject(
  db: DB,
  input: {
    workspaceId: string;
    userId: string;
    name: string;
    brief?: string;
    briefFiles?: { html: string; css: string; js: string };
    durationSeconds?: number;
    queuePreview?: boolean;
  },
): Promise<{ projectId: string; versionId: string; versionNumber: number }> {
  const name = sanitizeStudioText(input.name).trim().slice(0, 120) || "Untitled browser scene";
  const files = input.briefFiles ?? {
    html: `<main id="stage"><p class="kicker">IMAGINEER LABS · BROWSER STUDIO</p><h1>${escapeHtml(name)}</h1><p class="sub">Edit the HTML, CSS and JavaScript, or ask the AI to build this scene.</p></main>`,
    css: `#stage{position:absolute;inset:0;display:grid;place-content:center;gap:16px;padding:8vw;background:radial-gradient(circle at 30% 20%,#1f2a44,#0a0d18 70%);color:#f5f2ea;font-family:Georgia,serif}#stage h1{font-size:clamp(42px,8vw,140px);line-height:.95;margin:0;letter-spacing:-.03em}p{font-family:ui-sans-serif,system-ui,sans-serif;color:#a8b2c8;margin:0}.kicker{font-size:clamp(12px,1.4vw,20px);letter-spacing:.24em;color:#e8b45a}.sub{font-size:clamp(16px,2vw,30px);max-width:40ch;line-height:1.35}`,
    js: `STUDIO.onFrame((seconds, progress) => {\n  const stage = document.getElementById("stage");\n  if (stage) stage.style.transform = "scale(" + (1 + 0.04 * Math.sin(progress * Math.PI)) + ")";\n});`,
  };
  const duration = clampNumber(input.durationSeconds ?? 6, 6, 0.5, 600);
  buildBrowserStudioHtml({
    files,
    spec: {
      title: name,
      durationSeconds: duration,
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
      fps: DEFAULT_FPS,
      packages: [],
      preview: false,
      data: {},
    },
  });
  const { data: projectRow, error } = await db
    .from("browser_studio_projects")
    .insert({
      workspace_id: input.workspaceId,
      name,
      description: sanitizeStudioText(input.brief ?? "").slice(0, 1000),
      brief: sanitizeStudioText(input.brief ?? "").slice(0, 2000),
      kind: "custom",
      template_id: null,
      control_mode: "manual",
      status: "draft",
      metadata: {
        createdFrom: "manual",
      } as unknown as import("@/lib/supabase/database.types").Json,
      created_by: input.userId,
    })
    .select("id")
    .single();
  if (error || !projectRow)
    throw new BrowserStudioError(
      `Could not create the Browser Studio project: ${error?.message ?? "unknown error"}`,
    );
  const projectId = String(projectRow.id);
  const version = await createStudioVersion(db, {
    workspaceId: input.workspaceId,
    userId: input.userId,
    projectId,
    files,
    label: "Blank project",
    source: "manual",
    title: name,
    subtitle: "",
    packages: [],
    durationSeconds: duration,
    queuePreview: input.queuePreview !== false,
  });
  return { projectId, versionId: version.id, versionNumber: version.version_number };
}

export async function saveManualStudioVersion(
  db: DB,
  input: {
    workspaceId: string;
    userId: string;
    projectId: string;
    parentVersionId?: string | null;
    files: { html: string; css: string; js: string };
    label?: string;
    title?: string;
    subtitle?: string;
    durationSeconds?: number;
    /** Explicit in-page package selection for the new version ([] = none). */
    packages?: string[];
  },
): Promise<StudioVersionRow> {
  return createStudioVersion(db, {
    ...input,
    source: "manual",
    label: input.label ?? "Manual edit",
    queuePreview: true,
  });
}

export async function setStudioControlMode(
  db: DB,
  input: { workspaceId: string; projectId: string; mode: StudioControlMode },
): Promise<void> {
  const { error } = await db
    .from("browser_studio_projects")
    .update({ control_mode: input.mode })
    .eq("id", input.projectId)
    .eq("workspace_id", input.workspaceId);
  if (error)
    throw new BrowserStudioError(
      `Could not change the Browser Studio control mode: ${error.message}`,
    );
}

export async function duplicateStudioProject(
  db: DB,
  input: { workspaceId: string; userId: string; projectId: string },
): Promise<{ projectId: string; versionId: string | null }> {
  const bundle = await getStudioProject(db, input.workspaceId, input.projectId);
  if (!bundle)
    throw new BrowserStudioError("Browser Studio project not found.", false, "project_not_found");
  const name = sanitizeStudioText(`${bundle.project.name} (copy)`).slice(0, 120);
  const { data: projectRow, error } = await db
    .from("browser_studio_projects")
    .insert({
      workspace_id: input.workspaceId,
      name,
      description: bundle.project.description,
      brief: bundle.project.brief,
      kind: bundle.project.kind,
      template_id: bundle.project.template_id,
      control_mode: bundle.project.control_mode,
      status: "draft",
      metadata: {
        ...bundle.project.metadata,
        copiedFromProjectId: bundle.project.id,
      } as unknown as import("@/lib/supabase/database.types").Json,
      created_by: input.userId,
    })
    .select("id")
    .single();
  if (error || !projectRow)
    throw new BrowserStudioError(
      `Could not duplicate the Browser Studio project: ${error?.message ?? "unknown error"}`,
    );
  const newProjectId = String(projectRow.id);
  const sorted = [...bundle.versions].sort((a, b) => a.version_number - b.version_number);
  const idMap = new Map<string, string>();
  let currentVersionId: string | null = null;
  for (const version of sorted) {
    const { data: row, error: versionError } = await db
      .from("browser_studio_versions")
      .insert({
        project_id: newProjectId,
        workspace_id: input.workspaceId,
        version_number: version.version_number,
        label: version.label,
        source: version.source,
        parent_version_id: version.parent_version_id
          ? (idMap.get(version.parent_version_id) ?? null)
          : null,
        title: version.title,
        subtitle: version.subtitle,
        files: version.files as unknown as import("@/lib/supabase/database.types").Json,
        packages: version.packages as unknown as import("@/lib/supabase/database.types").Json,
        data: version.data as unknown as import("@/lib/supabase/database.types").Json,
        width: version.width,
        height: version.height,
        fps: version.fps,
        duration_seconds: version.duration_seconds,
        frame_count: version.frame_count,
        preview_status: "none",
        clip_status: "none",
        created_by: input.userId,
      })
      .select("id")
      .single();
    if (versionError || !row) {
      throw new BrowserStudioError(
        `Could not duplicate the Browser Studio version: ${versionError?.message ?? "unknown error"}`,
      );
    }
    idMap.set(version.id, String(row.id));
    if (version.id === bundle.currentVersion?.id) currentVersionId = String(row.id);
  }
  if (currentVersionId) {
    await db
      .from("browser_studio_projects")
      .update({ current_version_id: currentVersionId })
      .eq("id", newProjectId)
      .eq("workspace_id", input.workspaceId);
  }
  return { projectId: newProjectId, versionId: currentVersionId };
}

export async function getStudioSignedUrl(
  db: DB,
  bucket: "browser-renders" | "renders",
  path: string | null,
  ttlSeconds = 3600,
): Promise<string | null> {
  if (!path) return null;
  const { data, error } = await db.storage.from(bucket).createSignedUrl(path, ttlSeconds);
  if (error || !data) return null;
  return data.signedUrl;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export { PREVIEW_TIMEOUT_MS, CLIP_TIMEOUT_MS, randomUUID };
