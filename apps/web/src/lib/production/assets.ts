import "server-only";

import type { DB } from "@/lib/video/service";
import type { Database, Json } from "@/lib/supabase/database.types";

type AssetInsert = Database["public"]["Tables"]["production_assets"]["Insert"];

export interface ProductionAssetInput {
  workspaceId: string;
  projectId: string;
  runId?: string | null;
  kind: "image" | "video" | "audio" | "character" | "animation" | "other";
  name: string;
  storageBucket?: string | null;
  storagePath?: string | null;
  libraryAssetId?: string | null;
  mimeType?: string | null;
  bytes?: number | null;
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
  provenance: Record<string, unknown>;
}

/**
 * Registers a reference in the unified production asset registry. Idempotent:
 * an existing reference for the same library asset or storage object is
 * returned instead of duplicating rows (also safe under concurrent retries).
 */
export async function ensureProductionAsset(db: DB, input: ProductionAssetInput): Promise<string> {
  if (input.libraryAssetId) {
    const { data } = await db
      .from("production_assets")
      .select("id")
      .eq("workspace_id", input.workspaceId)
      .eq("library_asset_id", input.libraryAssetId)
      .maybeSingle();
    if (data) return data.id;
  }
  if (input.storagePath) {
    const { data } = await db
      .from("production_assets")
      .select("id")
      .eq("workspace_id", input.workspaceId)
      .eq("storage_bucket", input.storageBucket ?? "")
      .eq("storage_path", input.storagePath)
      .maybeSingle();
    if (data) return data.id;
  }

  const row: AssetInsert = {
    workspace_id: input.workspaceId,
    project_id: input.projectId,
    run_id: input.runId ?? null,
    kind: input.kind,
    name: input.name.slice(0, 200),
    storage_bucket: input.storageBucket ?? null,
    storage_path: input.storagePath ?? null,
    library_asset_id: input.libraryAssetId ?? null,
    mime_type: input.mimeType ?? null,
    bytes: input.bytes ?? null,
    width: input.width ?? null,
    height: input.height ?? null,
    duration_seconds: input.durationSeconds ?? null,
    provenance: input.provenance as unknown as Json,
  };
  const { data, error } = await db.from("production_assets").insert(row).select("id").single();
  if (error) {
    // A concurrent insert may have won the race; resolve to the existing row.
    if (input.libraryAssetId) {
      const { data: existing } = await db
        .from("production_assets")
        .select("id")
        .eq("workspace_id", input.workspaceId)
        .eq("library_asset_id", input.libraryAssetId)
        .maybeSingle();
      if (existing) return existing.id;
    }
    if (input.storagePath) {
      const { data: existing } = await db
        .from("production_assets")
        .select("id")
        .eq("workspace_id", input.workspaceId)
        .eq("storage_bucket", input.storageBucket ?? "")
        .eq("storage_path", input.storagePath)
        .maybeSingle();
      if (existing) return existing.id;
    }
    throw new Error(`Could not register production asset: ${error.message}`);
  }
  return data.id;
}

export async function listRunAssets(db: DB, runId: string) {
  const { data, error } = await db
    .from("production_assets")
    .select("*")
    .eq("run_id", runId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(`Could not load production assets: ${error.message}`);
  return data ?? [];
}
