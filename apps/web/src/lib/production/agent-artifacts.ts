import "server-only";

import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { DB } from "@/lib/video/service";
import { ensureProductionAsset } from "./assets";

/**
 * Persists external agent/tool artifacts into the existing private `connectors`
 * bucket (which accepts images, video, GLB and generic octet-stream files) and
 * references them through the unified production asset registry.
 *
 * Worker-only: uses the service-role key because the storage bucket has no
 * client upload policy (matching the existing connector worker behaviour). The
 * caller is the trusted production worker; no client ever sees the key.
 */

export interface AgentArtifactInput {
  path: string;
  name: string;
  absolutePath: string;
  sizeBytes: number;
  mimeType: string;
  dataBase64?: string;
}

export interface PersistedAgentArtifact {
  name: string;
  originalPath: string;
  storageBucket: "connectors";
  storagePath: string;
  mimeType: string;
  bytes: number;
  productionAssetId: string;
}

const BUCKET = "connectors" as const;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 20;

/** `connectors` bucket allowed MIME types; everything else is stored opaquely. */
const BUCKET_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "video/mp4",
  "video/webm",
  "model/gltf-binary",
]);

function storageMime(mimeType: string): string {
  return BUCKET_MIMES.has(mimeType) ? mimeType : "application/octet-stream";
}

function safeName(path: string): string {
  return basename(path)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

function assetKind(mimeType: string, path: string): "image" | "video" | "other" {
  if (mimeType.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(path)) return "image";
  if (mimeType.startsWith("video/") || /\.(mp4|webm)$/i.test(path)) return "video";
  return "other";
}

function workerServiceClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Production worker artifact persistence needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
    );
  }
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function persistAgentArtifacts(
  db: DB,
  input: {
    workspaceId: string;
    projectId: string;
    runId: string;
    stageKey: string;
    source: string;
    artifacts: readonly AgentArtifactInput[];
  },
): Promise<PersistedAgentArtifact[]> {
  if (input.artifacts.length === 0) return [];
  const storage = workerServiceClient();
  const stored: PersistedAgentArtifact[] = [];
  let index = 0;
  for (const artifact of input.artifacts) {
    if (stored.length >= MAX_FILES) break;
    if (artifact.sizeBytes > MAX_FILE_BYTES) continue;
    let bytes: Buffer;
    try {
      bytes =
        artifact.dataBase64 !== undefined
          ? Buffer.from(artifact.dataBase64, "base64")
          : await readFile(artifact.absolutePath);
    } catch {
      continue;
    }
    if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES) continue;
    const name = `${String(index + 1).padStart(2, "0")}-${safeName(artifact.path) || "artifact"}`;
    const storagePath = `agent-runs/${input.workspaceId}/${input.runId}/${input.stageKey}/${name}`;
    const contentType = storageMime(artifact.mimeType);
    const { error: uploadError } = await storage.storage
      .from(BUCKET)
      .upload(storagePath, bytes, { contentType, upsert: true });
    if (uploadError) {
      throw new Error(`Could not store agent artifact "${artifact.name}": ${uploadError.message}`);
    }
    const productionAssetId = await ensureProductionAsset(db, {
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      runId: input.runId,
      kind: assetKind(artifact.mimeType, artifact.path),
      name: artifact.path.slice(0, 160),
      storageBucket: BUCKET,
      storagePath,
      mimeType: artifact.mimeType,
      bytes: bytes.length,
      provenance: {
        source: input.source,
        runId: input.runId,
        stageKey: input.stageKey,
        originalPath: artifact.path,
      },
    });
    stored.push({
      name: artifact.name,
      originalPath: artifact.path,
      storageBucket: BUCKET,
      storagePath,
      mimeType: artifact.mimeType,
      bytes: bytes.length,
      productionAssetId,
    });
    index += 1;
  }
  return stored;
}
