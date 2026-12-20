import "server-only";

import type { DB } from "@/lib/video/service";

/**
 * Workspace media cleanup.
 *
 * Lists generated videos and preview/inspection frames that live in the
 * `renders` and `browser-renders` buckets and deletes selected items together
 * with the database records that point at them. Deletion runs under the
 * signed-in member's Supabase session; migration 20261228000000_media_cleanup.sql
 * adds the admin-only DELETE policies this depends on (jobs + storage objects).
 * No service-role client is used here.
 */

export type MediaTargetKind = "render" | "browser";
export type MediaCategory = "video" | "image";

export interface MediaCleanupItem {
  key: string;
  kind: MediaTargetKind;
  id: string;
  category: MediaCategory;
  title: string;
  source: string;
  detail: string;
  createdAt: string;
  bytes: number;
  href?: string;
}

export interface MediaCleanupTarget {
  kind: MediaTargetKind;
  id: string;
}

export interface MediaDeleteResult {
  deleted: number;
  freedBytes: number;
  failed: Array<{ kind: MediaTargetKind; id: string; error: string }>;
}

const RENDERS_BUCKET = "renders" as const;
const BROWSER_BUCKET = "browser-renders" as const;
const MAX_TARGETS = 100;
const LIST_PAGE = 500;

interface RenderJobRow {
  id: string;
  composition_name: string;
  status: string;
  output_path: string | null;
  output_bytes: number | null;
  width: number;
  height: number;
  fps: number;
  duration_in_frames: number;
  created_at: string;
  finished_at: string | null;
}

interface BrowserJobRow {
  id: string;
  engine: string;
  status: string;
  storage_path: string | null;
  width: number;
  height: number;
  fps: number;
  duration_in_frames: number;
  created_at: string;
  production_run_id: string | null;
}

interface ProductionAssetRow {
  id: string;
  run_id: string | null;
  name: string;
  storage_bucket: string | null;
  storage_path: string | null;
}

interface StudioProjectRow {
  id: string;
  name: string;
  kind: string;
}

interface StudioVersionRow {
  id: string;
  project_id: string;
  render_job_id: string | null;
  preview_job_id: string | null;
  clip_storage_path: string | null;
  preview_storage_path: string | null;
}

export function formatMediaBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Folder-scoped storage listing: full object path -> byte size. */
async function listBucketSizes(
  db: DB,
  bucket: typeof RENDERS_BUCKET | typeof BROWSER_BUCKET,
  workspaceId: string,
): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  let offset = 0;
  for (;;) {
    const { data, error } = await db.storage.from(bucket).list(workspaceId, {
      limit: LIST_PAGE,
      offset,
      sortBy: { column: "name", order: "asc" },
    });
    if (error) throw new Error(`Could not list ${bucket} storage: ${error.message}`);
    const entries = data ?? [];
    for (const entry of entries) {
      if (!entry.id) continue; // folder placeholder
      const size = Number((entry.metadata as { size?: number | string } | null)?.size ?? 0);
      sizes.set(`${workspaceId}/${entry.name}`, Number.isFinite(size) ? size : 0);
    }
    if (entries.length < LIST_PAGE) break;
    offset += LIST_PAGE;
    if (offset > 10_000) break;
  }
  return sizes;
}

function assetKey(bucket: string | null | undefined, path: string): string {
  return `${bucket ?? ""}\u0000${path}`;
}

function renderOutputPaths(outputPath: string): string[] {
  return [outputPath, outputPath.replace(/\.mp4$/i, ".png"), outputPath.replace(/\.mp4$/i, ".vtt")];
}

function projectHref(kind: string): string {
  return kind === "cinematic-scene" ? "/cinematic" : "/studio/browser";
}

export async function listMediaCleanupItems(
  db: DB,
  workspaceId: string,
): Promise<MediaCleanupItem[]> {
  const [
    renderQuery,
    browserQuery,
    assetQuery,
    projectQuery,
    versionQuery,
    renderSizes,
    browserSizes,
  ] = await Promise.all([
    db
      .from("render_jobs")
      .select(
        "id, composition_name, status, output_path, output_bytes, width, height, fps, duration_in_frames, created_at, finished_at",
      )
      .eq("workspace_id", workspaceId)
      .eq("status", "succeeded")
      .not("output_path", "is", null)
      .order("created_at", { ascending: false })
      .limit(1000),
    // browser_render_jobs is intentionally queried through the same loose
    // shape used by lib/browser-render/service.ts (the generated DB types do
    // not yet include the worker-owned table).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (db as any)
      .from("browser_render_jobs")
      .select(
        "id, engine, status, storage_path, width, height, fps, duration_in_frames, created_at, production_run_id",
      )
      .eq("workspace_id", workspaceId)
      .eq("status", "done")
      .not("storage_path", "is", null)
      .order("created_at", { ascending: false })
      .limit(1000),
    db
      .from("production_assets")
      .select("id, run_id, name, storage_bucket, storage_path")
      .eq("workspace_id", workspaceId)
      .not("storage_path", "is", null),
    db.from("browser_studio_projects").select("id, name, kind").eq("workspace_id", workspaceId),
    db
      .from("browser_studio_versions")
      .select(
        "id, project_id, render_job_id, preview_job_id, clip_storage_path, preview_storage_path",
      )
      .eq("workspace_id", workspaceId),
    listBucketSizes(db, RENDERS_BUCKET, workspaceId),
    listBucketSizes(db, BROWSER_BUCKET, workspaceId),
  ]);

  for (const [label, result] of [
    ["renders", renderQuery],
    ["studio clips", browserQuery],
    ["production assets", assetQuery],
    ["studio projects", projectQuery],
    ["studio versions", versionQuery],
  ] as const) {
    if (result.error) throw new Error(`Could not load ${label}: ${result.error.message}`);
  }

  const renderJobs = (renderQuery.data ?? []) as RenderJobRow[];
  const browserJobs = (browserQuery.data ?? []) as BrowserJobRow[];
  const assets = (assetQuery.data ?? []) as ProductionAssetRow[];
  const projects = (projectQuery.data ?? []) as StudioProjectRow[];
  const versions = (versionQuery.data ?? []) as StudioVersionRow[];

  // Production run titles for provenance labels / links.
  const runIds = new Set<string>();
  for (const asset of assets) if (asset.run_id) runIds.add(asset.run_id);
  for (const job of browserJobs) if (job.production_run_id) runIds.add(job.production_run_id);
  const runTitles = new Map<string, string>();
  if (runIds.size > 0) {
    const { data: runs, error } = await db
      .from("production_runs")
      .select("id, title")
      .eq("workspace_id", workspaceId)
      .in("id", [...runIds]);
    if (error) throw new Error(`Could not load production runs: ${error.message}`);
    for (const run of runs ?? []) runTitles.set(run.id, run.title);
  }

  const assetsByPath = new Map<string, ProductionAssetRow>();
  for (const asset of assets) {
    if (!asset.storage_path || !asset.storage_bucket) continue;
    const key = assetKey(asset.storage_bucket, asset.storage_path);
    if (!assetsByPath.has(key)) assetsByPath.set(key, asset);
  }
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const versionByJobId = new Map<string, StudioVersionRow>();
  const versionByClipPath = new Map<string, StudioVersionRow>();
  const versionByPreviewPath = new Map<string, StudioVersionRow>();
  for (const version of versions) {
    if (version.render_job_id && !versionByJobId.has(version.render_job_id)) {
      versionByJobId.set(version.render_job_id, version);
    }
    if (version.preview_job_id && !versionByJobId.has(version.preview_job_id)) {
      versionByJobId.set(version.preview_job_id, version);
    }
    if (version.clip_storage_path) versionByClipPath.set(version.clip_storage_path, version);
    if (version.preview_storage_path)
      versionByPreviewPath.set(version.preview_storage_path, version);
  }

  const items: MediaCleanupItem[] = [];

  // ── Rendered videos (renders bucket): Video Core exports incl. production finals ──
  for (const job of renderJobs) {
    if (!job.output_path) continue;
    const paths = renderOutputPaths(job.output_path);
    const bytes = paths.reduce((sum, path) => sum + (renderSizes.get(path) ?? 0), 0);
    const asset = assetsByPath.get(assetKey(RENDERS_BUCKET, job.output_path));
    const run = asset?.run_id ? runTitles.get(asset.run_id) : null;
    const title = asset?.name || job.composition_name || "Untitled render";
    const source = run ? `Production · ${run}` : "Project render";
    const seconds = job.duration_in_frames / Math.max(1, job.fps);
    const createdAt = job.finished_at ?? job.created_at;
    items.push({
      key: `render:${job.id}`,
      kind: "render",
      id: job.id,
      category: "video",
      title,
      source,
      detail: `${job.width}×${job.height} · ${job.fps} fps · ${seconds.toFixed(1)}s`,
      createdAt,
      bytes,
      href: `/renders/${job.id}/download?kind=mp4`,
    });
  }

  // ── Studio clips & preview/inspection frames (browser-renders bucket) ──
  for (const job of browserJobs) {
    const path = job.storage_path;
    if (!path) continue;
    const extension = path.toLowerCase().split(".").pop() ?? "";
    if (extension !== "mp4" && extension !== "png") continue;
    if (!browserSizes.has(path)) continue; // file already gone; nothing to free
    const category: MediaCategory = extension === "mp4" ? "video" : "image";
    const bytes = browserSizes.get(path) ?? 0;
    const asset = assetsByPath.get(assetKey(BROWSER_BUCKET, path));
    const run = asset?.run_id ? runTitles.get(asset.run_id) : null;
    const version =
      versionByJobId.get(job.id) ?? versionByClipPath.get(path) ?? versionByPreviewPath.get(path);
    const project = version ? projectById.get(version.project_id) : null;
    const seconds = job.duration_in_frames / Math.max(1, job.fps);

    let title: string;
    let source: string;
    let href: string | undefined;

    if (asset) {
      title = asset.name;
      source = run ? `Production · ${run}` : "Production asset";
      href = asset.run_id ? `/productions/${asset.run_id}` : undefined;
    } else if (project) {
      const suffix =
        category === "image"
          ? job.engine === "studio_inspect"
            ? " — inspection frame"
            : " — preview frame"
          : "";
      title = `${project.name}${suffix}`;
      source = project.kind === "cinematic-scene" ? "Cinematic Scene Studio" : "Browser Studio";
      href = projectHref(project.kind);
    } else if (run && job.production_run_id) {
      title = `${run} — studio clip`;
      source = `Production · ${run}`;
      href = `/productions/${job.production_run_id}`;
    } else if (job.engine === "browser_scene") {
      title = category === "video" ? "Cinematic 2D template render" : "Cinematic 2D template frame";
      source = "Cinematic Studio · Quick template";
      href = "/cinematic?tab=templates";
    } else if (job.engine === "hyperframes") {
      title = category === "video" ? "HyperFrames composition clip" : "HyperFrames frame";
      source = "HyperFrames renderer";
    } else {
      title = category === "video" ? "Studio scene clip" : "Studio preview frame";
      source = "Browser renderer";
    }

    items.push({
      key: `browser:${job.id}`,
      kind: "browser",
      id: job.id,
      category,
      title,
      source,
      detail:
        category === "video"
          ? `${job.width}×${job.height} · ${job.fps} fps · ${seconds.toFixed(1)}s`
          : `${job.width}×${job.height} still`,
      createdAt: job.created_at,
      bytes,
      href,
    });
  }

  return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

function normalizeTargets(targets: MediaCleanupTarget[]): MediaCleanupTarget[] {
  const seen = new Set<string>();
  const normalized: MediaCleanupTarget[] = [];
  for (const target of Array.isArray(targets) ? targets : []) {
    if (!target || (target.kind !== "render" && target.kind !== "browser")) continue;
    if (typeof target.id !== "string" || !/^[0-9a-f-]{36}$/i.test(target.id)) continue;
    const key = `${target.kind}:${target.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({ kind: target.kind, id: target.id });
    if (normalized.length >= MAX_TARGETS) break;
  }
  return normalized;
}

export async function deleteMediaItems(
  db: DB,
  input: { workspaceId: string; targets: MediaCleanupTarget[] },
): Promise<MediaDeleteResult> {
  const { workspaceId } = input;
  const targets = normalizeTargets(input.targets);
  const result: MediaDeleteResult = { deleted: 0, freedBytes: 0, failed: [] };
  if (targets.length === 0) return result;

  const renderIds = targets.filter((t) => t.kind === "render").map((t) => t.id);
  const browserIds = targets.filter((t) => t.kind === "browser").map((t) => t.id);

  const renderRows = new Map<string, RenderJobRow>();
  if (renderIds.length > 0) {
    const { data, error } = await db
      .from("render_jobs")
      .select(
        "id, composition_name, status, output_path, output_bytes, width, height, fps, duration_in_frames, created_at, finished_at",
      )
      .eq("workspace_id", workspaceId)
      .in("id", renderIds);
    if (error) throw new Error(`Could not load renders: ${error.message}`);
    for (const row of (data ?? []) as RenderJobRow[]) renderRows.set(row.id, row);
  }

  const browserRows = new Map<string, BrowserJobRow>();
  if (browserIds.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (db as any)
      .from("browser_render_jobs")
      .select(
        "id, engine, status, storage_path, width, height, fps, duration_in_frames, created_at, production_run_id",
      )
      .eq("workspace_id", workspaceId)
      .in("id", browserIds);
    if (error) throw new Error(`Could not load studio clips: ${error.message}`);
    for (const row of (data ?? []) as BrowserJobRow[]) browserRows.set(row.id, row);
  }

  // Byte sizes are advisory (used for the "freed" summary); deletion still
  // proceeds if listing fails.
  const renderSizes = await listBucketSizes(db, RENDERS_BUCKET, workspaceId).catch(
    () => new Map<string, number>(),
  );
  const browserSizes = await listBucketSizes(db, BROWSER_BUCKET, workspaceId).catch(
    () => new Map<string, number>(),
  );

  for (const target of targets) {
    try {
      if (target.kind === "render") {
        const job = renderRows.get(target.id);
        if (!job) throw new Error("This render no longer exists.");
        if (job.status === "queued" || job.status === "rendering") {
          throw new Error("Cancel the active render before deleting it.");
        }
        const paths = job.output_path ? renderOutputPaths(job.output_path) : [];
        const bytes =
          paths.reduce((sum, path) => sum + (renderSizes.get(path) ?? 0), 0) ||
          job.output_bytes ||
          0;

        if (paths.length > 0) {
          const { error: removeError } = await db.storage.from(RENDERS_BUCKET).remove(paths);
          if (removeError)
            throw new Error(`Could not remove the stored file(s): ${removeError.message}`);
          const { error: assetError } = await db
            .from("production_assets")
            .delete()
            .eq("workspace_id", workspaceId)
            .eq("storage_bucket", RENDERS_BUCKET)
            .in("storage_path", paths);
          if (assetError)
            throw new Error(`Could not detach production asset rows: ${assetError.message}`);
        }
        const { error: jobError } = await db
          .from("render_jobs")
          .delete()
          .eq("id", job.id)
          .eq("workspace_id", workspaceId);
        if (jobError) throw new Error(`Could not remove the render record: ${jobError.message}`);

        result.deleted += 1;
        result.freedBytes += bytes;
        continue;
      }

      const job = browserRows.get(target.id);
      if (!job) throw new Error("This studio clip no longer exists.");
      if (job.status === "queued" || job.status === "rendering") {
        throw new Error("Wait for or stop the active studio render before deleting it.");
      }
      const path = job.storage_path;
      const bytes = path ? (browserSizes.get(path) ?? 0) : 0;

      // Clear clip/preview references on Browser Studio versions first so no
      // project keeps claiming a "ready" clip whose file is being removed.
      if (path) {
        const clipPatch = {
          clip_status: "none",
          clip_storage_path: null,
          clip_media_probe: null,
          render_job_id: null,
        } as never;
        const { error: clipError } = await db
          .from("browser_studio_versions")
          .update(clipPatch)
          .eq("workspace_id", workspaceId)
          .eq("clip_storage_path", path);
        if (clipError)
          throw new Error(`Could not clear studio clip references: ${clipError.message}`);

        const previewPatch = {
          preview_status: "none",
          preview_storage_path: null,
          preview_job_id: null,
        } as never;
        const { error: previewError } = await db
          .from("browser_studio_versions")
          .update(previewPatch)
          .eq("workspace_id", workspaceId)
          .eq("preview_storage_path", path);
        if (previewError)
          throw new Error(`Could not clear studio preview references: ${previewError.message}`);
      }

      // Jobs can be referenced directly even if clip_storage_path was already cleared.
      const { error: jobClipError } = await db
        .from("browser_studio_versions")
        .update({
          clip_status: "none",
          clip_storage_path: null,
          clip_media_probe: null,
          render_job_id: null,
        } as never)
        .eq("workspace_id", workspaceId)
        .eq("render_job_id", job.id);
      if (jobClipError)
        throw new Error(`Could not clear studio clip references: ${jobClipError.message}`);
      const { error: jobPreviewError } = await db
        .from("browser_studio_versions")
        .update({
          preview_status: "none",
          preview_storage_path: null,
          preview_job_id: null,
        } as never)
        .eq("workspace_id", workspaceId)
        .eq("preview_job_id", job.id);
      if (jobPreviewError)
        throw new Error(`Could not clear studio preview references: ${jobPreviewError.message}`);

      if (path) {
        const { error: removeError } = await db.storage.from(BROWSER_BUCKET).remove([path]);
        if (removeError)
          throw new Error(`Could not remove the stored file: ${removeError.message}`);
        const { error: assetError } = await db
          .from("production_assets")
          .delete()
          .eq("workspace_id", workspaceId)
          .eq("storage_bucket", BROWSER_BUCKET)
          .eq("storage_path", path);
        if (assetError)
          throw new Error(`Could not detach production asset rows: ${assetError.message}`);
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error: jobError } = await (db as any)
        .from("browser_render_jobs")
        .delete()
        .eq("id", job.id)
        .eq("workspace_id", workspaceId);
      if (jobError) throw new Error(`Could not remove the studio job record: ${jobError.message}`);

      result.deleted += 1;
      result.freedBytes += bytes;
    } catch (error) {
      result.failed.push({
        kind: target.kind,
        id: target.id,
        error: error instanceof Error ? error.message : "Delete failed.",
      });
    }
  }

  return result;
}
