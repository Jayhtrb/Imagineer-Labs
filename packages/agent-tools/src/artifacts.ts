import { cp, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";

export interface Artifact {
  /** Path relative to the run workspace, using forward slashes. */
  path: string;
  absolutePath: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
}

export interface ArtifactListOptions {
  maxFiles?: number;
  maxDepth?: number;
  maxBytesPerFile?: number;
  ignoreHidden?: boolean;
}

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".exr": "image/x-exr",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".json": "application/json",
  ".jsonl": "application/x-ndjson",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".py": "text/x-python",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".ts": "text/typescript",
  ".html": "text/html",
  ".css": "text/css",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".blend": "application/x-blender",
  ".zip": "application/zip",
  ".srt": "application/x-subrip",
  ".vtt": "text/vtt",
};

export function mimeTypeForPath(path: string): string {
  return MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

function isIgnoredName(name: string, ignoreHidden: boolean): boolean {
  if (ignoreHidden && name.startsWith(".")) return true;
  return name === "node_modules" || name === ".git" || name === ".hermes";
}

/**
 * Lists files produced inside a workspace. Hidden paths, `.hermes`, `.git` and
 * `node_modules` are skipped; symlinks are never followed.
 */
export async function listArtifacts(
  rootDir: string,
  options: ArtifactListOptions = {},
): Promise<Artifact[]> {
  const root = resolve(rootDir);
  const maxFiles = options.maxFiles ?? 60;
  const maxDepth = options.maxDepth ?? 4;
  const maxBytesPerFile = options.maxBytesPerFile ?? 64 * 1024 * 1024;
  const ignoreHidden = options.ignoreHidden ?? true;
  const found: Artifact[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (found.length >= maxFiles || depth > maxDepth) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (found.length >= maxFiles) return;
      if (isIgnoredName(entry.name, ignoreHidden)) continue;
      const absolutePath = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(absolutePath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      let size = 0;
      try {
        const info = await stat(absolutePath);
        size = info.size;
      } catch {
        continue;
      }
      if (size > maxBytesPerFile) continue;
      const path = relative(root, absolutePath).split(sep).join("/");
      found.push({
        path,
        absolutePath,
        name: basename(absolutePath),
        sizeBytes: size,
        mimeType: mimeTypeForPath(absolutePath),
      });
    }
  }

  await walk(root, 0);
  return found;
}

export interface ArtifactDataOptions {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

export interface ArtifactWithData extends Artifact {
  dataBase64?: string;
}

/** Reads artifact bytes for transport (MCP content / upload) with strict caps. */
export async function readArtifactData(
  artifacts: readonly Artifact[],
  options: ArtifactDataOptions = {},
): Promise<ArtifactWithData[]> {
  const maxFiles = options.maxFiles ?? 8;
  const maxFileBytes = options.maxFileBytes ?? 12 * 1024 * 1024;
  const maxTotalBytes = options.maxTotalBytes ?? 24 * 1024 * 1024;
  const output: ArtifactWithData[] = [];
  let total = 0;
  for (const artifact of artifacts) {
    if (output.length >= maxFiles) break;
    if (artifact.sizeBytes > maxFileBytes) {
      output.push({ ...artifact });
      continue;
    }
    if (total + artifact.sizeBytes > maxTotalBytes) {
      output.push({ ...artifact });
      continue;
    }
    try {
      const bytes = await readFile(artifact.absolutePath);
      total += bytes.length;
      output.push({ ...artifact, dataBase64: bytes.toString("base64") });
    } catch {
      output.push({ ...artifact });
    }
  }
  return output;
}

/** Copies artifact files into a caller-selected directory (used for persisted outputs). */
export async function copyArtifacts(
  artifacts: readonly Artifact[],
  destinationDir: string,
): Promise<Artifact[]> {
  const destination = resolve(destinationDir);
  await mkdir(destination, { recursive: true });
  const copied: Artifact[] = [];
  for (const artifact of artifacts) {
    const target = join(destination, artifact.path);
    await mkdir(resolve(target, ".."), { recursive: true });
    await cp(artifact.absolutePath, target, { force: true });
    copied.push({ ...artifact, absolutePath: target });
  }
  return copied;
}
