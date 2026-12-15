import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { probeRenderedOutput, type OutputProbe } from "./probe";

export class MixedAssemblyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MixedAssemblyError";
  }
}

interface AssemblyClip {
  bucket?: string;
  path: string;
  browserJobId?: string;
  engine?: string;
}

interface AssemblyScene {
  sceneId: string;
  startFrame: number;
  endFrame: number;
  clip?: AssemblyClip;
}

export interface AssemblySpec {
  version: 1;
  totalFrames: number;
  fps: number;
  width: number;
  height: number;
  scenes: AssemblyScene[];
}

const ASSEMBLY_BUCKETS = new Set(["browser-renders", "renders"]);

export function parseAssemblySpec(value: unknown): AssemblySpec {
  if (!value || typeof value !== "object") {
    throw new MixedAssemblyError("Assembly manifest is missing or not an object.");
  }
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) throw new MixedAssemblyError("Assembly manifest version must be 1.");
  const totalFrames = Number(raw.totalFrames);
  const fps = Number(raw.fps);
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (!Number.isInteger(totalFrames) || totalFrames <= 0 || !(fps > 0) || !(width > 0) || !(height > 0)) {
    throw new MixedAssemblyError("Assembly manifest has invalid frame/format dimensions.");
  }
  if (!Array.isArray(raw.scenes) || raw.scenes.length === 0) {
    throw new MixedAssemblyError("Assembly manifest has no scenes.");
  }
  const scenes: AssemblyScene[] = [];
  let cursor = 0;
  for (const entry of raw.scenes) {
    if (!entry || typeof entry !== "object") {
      throw new MixedAssemblyError("Assembly scene is not an object.");
    }
    const s = entry as Record<string, unknown>;
    const sceneId = String(s.sceneId ?? "");
    const startFrame = Number(s.startFrame);
    const endFrame = Number(s.endFrame);
    if (!sceneId || !Number.isInteger(startFrame) || !Number.isInteger(endFrame)) {
      throw new MixedAssemblyError("Assembly scene has an invalid id or frame range.");
    }
    if (startFrame !== cursor || endFrame <= startFrame) {
      throw new MixedAssemblyError(
        `Assembly scenes must be contiguous: expected start ${cursor} for "${sceneId}", got ${startFrame}..${endFrame}.`,
      );
    }
    cursor = endFrame;
    let clip: AssemblyClip | undefined;
    if (s.clip !== undefined && s.clip !== null) {
      const c = s.clip as Record<string, unknown>;
      const bucket = String(c.bucket ?? "browser-renders");
      const path = String(c.path ?? "");
      if (!ASSEMBLY_BUCKETS.has(bucket) || !path || path.includes("..") || path.startsWith("/")) {
        throw new MixedAssemblyError(`Assembly clip for "${sceneId}" has an invalid bucket or path.`);
      }
      clip = {
        bucket,
        path,
        ...(c.browserJobId ? { browserJobId: String(c.browserJobId) } : {}),
        ...(c.engine ? { engine: String(c.engine) } : {}),
      };
    }
    scenes.push({ sceneId, startFrame, endFrame, ...(clip ? { clip } : {}) });
  }
  if (cursor !== totalFrames) {
    throw new MixedAssemblyError(
      `Assembly scenes cover ${cursor} frames but the composition has ${totalFrames}.`,
    );
  }
  if (!scenes.some((s) => s.clip)) {
    throw new MixedAssemblyError("Assembly manifest has no browser clips.");
  }
  return { version: 1, totalFrames, fps, width, height, scenes };
}

function runFfmpeg(
  ffmpegPath: string,
  args: string[],
  signal?: AbortSignal,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      resolve(code);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
      reject(error);
    };
    const onAbort = () => fail(new MixedAssemblyError("Mixed assembly canceled."));
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stderr.on("data", (c: Buffer) => {
      stderr = (stderr + c.toString()).slice(-8000);
    });
    child.on("error", (e) => fail(new MixedAssemblyError(`Could not start ffmpeg: ${e.message}`)));
    child.on("close", (code) => {
      if (code === 0) finish(0);
      else
        fail(
          new MixedAssemblyError(
            `Mixed assembly ffmpeg exited ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
          ),
        );
    });
  });
}

/** Loads a validated clip from workspace storage into the job's temp directory. */
async function downloadClip(
  db: SupabaseClient,
  workspaceId: string,
  clip: AssemblyClip,
  dest: string,
): Promise<void> {
  const bucket = clip.bucket ?? "browser-renders";
  if (!clip.path.startsWith(`${workspaceId}/`)) {
    throw new MixedAssemblyError("Assembly clip is outside this workspace's storage folder.");
  }
  const { data, error } = await db.storage.from(bucket).download(clip.path);
  if (error || !data) {
    throw new MixedAssemblyError(
      `Could not download assembly clip ${clip.path}: ${error?.message ?? "empty"}`,
    );
  }
  const bytes = Buffer.from(await data.arrayBuffer());
  if (bytes.length === 0) throw new MixedAssemblyError("Assembly clip is empty.");
  await writeFile(dest, bytes);
}

export interface AssembleResult {
  path: string;
  probe: OutputProbe;
  renderMs: number;
  clipsUsed: number;
}

/**
 * Replaces composition video slots with validated browser-rendered scene clips.
 * The composition's audio and subtitle streams are copied from the base render,
 * so narration timing, music and subtitles stay exactly aligned to the timeline
 * the scene clips were rendered for.
 */
export async function assembleMixedVideo(options: {
  db: SupabaseClient;
  workspaceId: string;
  baseFile: string;
  assembly: unknown;
  workDir: string;
  ffmpegPath?: string;
  jobWidth: number;
  jobHeight: number;
  jobFps: number;
  jobDurationInFrames: number;
  signal?: AbortSignal;
}): Promise<AssembleResult> {
  const started = performance.now();
  const spec = parseAssemblySpec(options.assembly);
  if (
    spec.totalFrames !== options.jobDurationInFrames ||
    Math.abs(spec.fps - options.jobFps) > 0.05 ||
    spec.width !== options.jobWidth ||
    spec.height !== options.jobHeight
  ) {
    throw new MixedAssemblyError(
      `Assembly manifest (${spec.width}x${spec.height}@${spec.fps}, ${spec.totalFrames} frames) does not match the render job (${options.jobWidth}x${options.jobHeight}@${options.jobFps}, ${options.jobDurationInFrames} frames).`,
    );
  }
  const ffmpegPath = options.ffmpegPath ?? "ffmpeg";
  const clipsDir = join(options.workDir, "clips");
  await mkdir(clipsDir, { recursive: true });

  // Download and independently validate every clip before building the graph.
  const inputFiles: string[] = [options.baseFile];
  const clipInputIndex = new Map<number, number>();
  for (let i = 0; i < spec.scenes.length; i++) {
    const scene = spec.scenes[i]!;
    if (!scene.clip) continue;
    const dest = join(clipsDir, `clip-${String(i).padStart(3, "0")}.mp4`);
    await downloadClip(options.db, options.workspaceId, scene.clip, dest);
    const clipProbe = await probeRenderedOutput(dest, ffmpegPath);
    const expected = (scene.endFrame - scene.startFrame) / spec.fps;
    if (
      clipProbe.videoStreams < 1 ||
      clipProbe.width !== spec.width ||
      clipProbe.height !== spec.height ||
      Math.abs(clipProbe.fps - spec.fps) > 0.05 ||
      Math.abs(clipProbe.durationSeconds - expected) > Math.max(0.25, 2 / spec.fps)
    ) {
      throw new MixedAssemblyError(
        `Scene clip for "${scene.sceneId}" failed validation: ${clipProbe.width}x${clipProbe.height}@${clipProbe.fps} ${clipProbe.durationSeconds}s, expected ${spec.width}x${spec.height}@${spec.fps} ${expected}s.`,
      );
    }
    clipInputIndex.set(i, inputFiles.length);
    inputFiles.push(dest);
  }

  const filters: string[] = [];
  const labels: string[] = [];
  spec.scenes.forEach((scene, i) => {
    const frames = scene.endFrame - scene.startFrame;
    const clipIndex = clipInputIndex.get(i);
    if (clipIndex !== undefined) {
      filters.push(
        `[${clipIndex}:v]trim=start_frame=0:end_frame=${frames},setpts=PTS-STARTPTS,scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p[v${i}]`,
      );
    } else {
      filters.push(
        `[0:v]trim=start_frame=${scene.startFrame}:end_frame=${scene.endFrame},setpts=PTS-STARTPTS,scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p[v${i}]`,
      );
    }
    labels.push(`[v${i}]`);
  });
  filters.push(`${labels.join("")}concat=n=${spec.scenes.length}:v=1:a=0[vout]`);

  const output = join(options.workDir, "mixed.mp4");
  const args = ["-hide_banner", "-loglevel", "error", "-y"];
  for (const file of inputFiles) args.push("-i", file);
  args.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[vout]",
    "-map",
    "0:a?",
    "-map",
    "0:s?",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "copy",
    "-c:s",
    "copy",
    "-movflags",
    "+faststart",
    "-r",
    String(spec.fps),
    output,
  );
  await runFfmpeg(ffmpegPath, args, options.signal);

  const probe = await probeRenderedOutput(output, ffmpegPath);
  const expectedDuration = spec.totalFrames / spec.fps;
  if (
    probe.videoStreams < 1 ||
    probe.width !== spec.width ||
    probe.height !== spec.height ||
    Math.abs(probe.fps - spec.fps) > 0.05 ||
    Math.abs(probe.durationSeconds - expectedDuration) > Math.max(0.3, 2 / spec.fps)
  ) {
    throw new MixedAssemblyError(
      `Mixed output failed validation: ${probe.width}x${probe.height}@${probe.fps} ${probe.durationSeconds}s, expected ${spec.width}x${spec.height}@${spec.fps} ${expectedDuration}s.`,
    );
  }
  return {
    path: output,
    probe,
    renderMs: Math.round(performance.now() - started),
    clipsUsed: clipInputIndex.size,
  };
}
