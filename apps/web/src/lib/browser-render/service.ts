import "server-only";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = { from: (table: string) => any };

export type BrowserRenderStatus = "queued" | "rendering" | "done" | "failed";

export interface BrowserRenderJobSummary {
  id: string;
  workspaceId: string;
  status: BrowserRenderStatus;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  storagePath: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface CreateBrowserRenderJobInput {
  workspaceId: string;
  sceneHtml: string;
  width?: number;
  height?: number;
  fps?: number;
  durationInFrames: number;
  /** Production linkage and engine selection for Wave 1 scene rendering. */
  productionRunId?: string | null;
  productionStageId?: string | null;
  engine?: "browser_scene" | "hyperframes" | "studio_preview" | "studio_inspect";
}

export async function createBrowserRenderJob(
  db: DB,
  input: CreateBrowserRenderJobInput,
): Promise<BrowserRenderJobSummary> {
  const { data, error } = await db
    .from("browser_render_jobs")
    .insert({
      workspace_id: input.workspaceId,
      scene_html: input.sceneHtml,
      width: input.width ?? 1920,
      height: input.height ?? 1080,
      fps: input.fps ?? 30,
      duration_in_frames: input.durationInFrames,
      ...(input.engine ? { engine: input.engine } : {}),
      ...(input.productionRunId ? { production_run_id: input.productionRunId } : {}),
      ...(input.productionStageId ? { production_stage_id: input.productionStageId } : {}),
    })
    .select(
      "id, workspace_id, status, width, height, fps, duration_in_frames, storage_path, error, created_at, finished_at",
    )
    .single();

  if (error) throw new Error(error.message);
  return mapRow(data);
}

export async function listBrowserRenderJobs(
  db: DB,
  workspaceId: string,
  limit = 20,
): Promise<BrowserRenderJobSummary[]> {
  const { data, error } = await db
    .from("browser_render_jobs")
    .select(
      "id, workspace_id, status, width, height, fps, duration_in_frames, storage_path, error, created_at, finished_at",
    )
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) throw new Error(error.message);
  return (data ?? []).map(mapRow);
}

export async function getBrowserRenderJob(
  db: DB,
  id: string,
): Promise<BrowserRenderJobSummary | null> {
  const { data, error } = await db
    .from("browser_render_jobs")
    .select(
      "id, workspace_id, status, width, height, fps, duration_in_frames, storage_path, error, created_at, finished_at",
    )
    .eq("id", id)
    .single();

  if (error) return null;
  return mapRow(data);
}

function mapRow(row: {
  id: string;
  workspace_id: string;
  status: string;
  width: number;
  height: number;
  fps: number;
  duration_in_frames: number;
  storage_path: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}): BrowserRenderJobSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    status: row.status as BrowserRenderStatus,
    width: row.width,
    height: row.height,
    fps: row.fps,
    durationInFrames: row.duration_in_frames,
    storagePath: row.storage_path,
    error: row.error,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}
