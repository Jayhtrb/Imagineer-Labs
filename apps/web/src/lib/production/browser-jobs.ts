import "server-only";

import type { DB } from "@/lib/video/service";

export interface BrowserRenderJobRow {
  id: string;
  workspace_id: string;
  production_run_id: string | null;
  production_stage_id: string | null;
  engine: string | null;
  status: string;
  progress: number | null;
  storage_path: string | null;
  error: string | null;
  media_probe: unknown;
  finished_at: string | null;
}

/**
 * Reads browser render job rows through the member-scoped client. RLS allows
 * workspace members to read their own jobs; no service-role access is needed
 * in the production capability.
 */
export async function getBrowserRenderJobRows(
  db: DB,
  ids: readonly string[],
): Promise<BrowserRenderJobRow[]> {
  if (ids.length === 0) return [];
  const { data, error } = await db
    .from("browser_render_jobs" as never)
    .select(
      "id, workspace_id, production_run_id, production_stage_id, engine, status, progress, storage_path, error, media_probe, finished_at",
    )
    .in("id", ids as string[]);
  if (error) throw new Error(`Could not read browser render jobs: ${error.message}`);
  return (data ?? []) as unknown as BrowserRenderJobRow[];
}
