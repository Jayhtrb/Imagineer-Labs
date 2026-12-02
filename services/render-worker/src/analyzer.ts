import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkerConfig } from "./config";
import type { Log } from "./worker";

const execFileAsync = promisify(execFile);

export const REFERENCES_BUCKET = "references";

export interface Probe {
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  cuts: { at: number; strength?: number }[];
  scenes: { start: number; end: number }[];
}

interface FfprobeStream {
  codec_type?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string };
}

function ffprobePath(ffmpegPath?: string): string {
  return ffmpegPath ? join(dirname(ffmpegPath), "ffprobe") : "ffprobe";
}

/** Parses an ffmpeg rate string ("30000/1001", "30/1", "30", "0/0"). */
function parseRate(rate: string | undefined): number {
  if (!rate) return 0;
  const [num, den] = rate.split("/").map(Number);
  if (!num || !Number.isFinite(num)) return 0;
  if (!den || !Number.isFinite(den) || den === 0) return num;
  return num / den;
}

/** Best-effort scene cuts via ffmpeg's scene-change filter; empty on any error. */
async function detectCuts(filePath: string, ffmpegPath?: string): Promise<number[]> {
  const { stderr } = await execFileAsync(
    ffmpegPath ?? "ffmpeg",
    ["-i", filePath, "-vf", "select='gt(scene,0.4)',showinfo", "-f", "null", "-"],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const times: number[] = [];
  const re = /pts_time:([0-9]+(?:\.[0-9]+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stderr))) {
    const t = Number.parseFloat(match[1]!);
    if (Number.isFinite(t)) times.push(t);
  }
  return times;
}

function scenesFromCuts(cuts: number[], duration: number): { start: number; end: number }[] {
  if (!duration || duration <= 0) return [];
  const points = [0, ...cuts.filter((c) => c > 0 && c < duration), duration];
  const scenes: { start: number; end: number }[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]!;
    const end = points[i + 1]!;
    if (end - start > 0.001) scenes.push({ start, end });
  }
  return scenes;
}

/**
 * Measures a video with ffprobe (duration, resolution, fps, audio) and best-
 * effort scene cuts with ffmpeg. Every field degrades gracefully: missing fps
 * or duration fall back to the format block, and scene detection failures leave
 * cuts/scenes empty.
 */
export async function probeVideo(filePath: string, ffmpegPath?: string): Promise<Probe> {
  const { stdout } = await execFileAsync(
    ffprobePath(ffmpegPath),
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout) as FfprobeOutput;
  const video = (parsed.streams ?? []).find((s) => s.codec_type === "video");
  const audio = (parsed.streams ?? []).find((s) => s.codec_type === "audio");

  const formatDuration = Number.parseFloat(parsed.format?.duration ?? "");
  const streamDuration = Number.parseFloat(video?.duration ?? "");
  const durationSeconds =
    (Number.isFinite(formatDuration) && formatDuration > 0 ? formatDuration : streamDuration) || 0;

  let cuts: number[] = [];
  try {
    cuts = await detectCuts(filePath, ffmpegPath);
  } catch {
    cuts = [];
  }

  return {
    durationSeconds,
    width: Math.round(video?.width ?? 0),
    height: Math.round(video?.height ?? 0),
    fps: parseRate(video?.r_frame_rate ?? video?.avg_frame_rate),
    hasAudio: !!audio,
    cuts: cuts.map((at) => ({ at })),
    scenes: scenesFromCuts(cuts, durationSeconds),
  };
}

interface ClaimedReference {
  id: string;
  storage_path: string;
}

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 900);
}

/**
 * Claims and probes at most one reference video. Never throws for video-level
 * failures; the video is failed via RPC and the temp dir is always cleaned.
 */
export async function processNextReference(
  db: SupabaseClient,
  config: Pick<WorkerConfig, "workerId" | "ffmpegPath">,
  log: Log = () => {},
): Promise<{ status: "idle" | "probed" | "failed" }> {
  const { data, error } = await db.rpc("claim_reference_video", {
    p_worker_id: config.workerId,
  });
  if (error) throw new Error(`Could not claim a reference video: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as ClaimedReference | undefined;
  if (!row) return { status: "idle" };

  log("analyzer.claimed", { videoId: row.id });
  const workDir = await mkdtemp(join(tmpdir(), "analyzer-"));
  try {
    const { data: blob, error: downloadError } = await db.storage
      .from(REFERENCES_BUCKET)
      .download(row.storage_path);
    if (downloadError || !blob)
      throw new Error(`Could not download reference video: ${downloadError?.message ?? "empty"}`);

    const filePath = join(workDir, "input");
    await writeFile(filePath, Buffer.from(await blob.arrayBuffer()));
    const probe = await probeVideo(filePath, config.ffmpegPath);

    const { error: completeError } = await db.rpc("complete_reference_video_probe", {
      p_video_id: row.id,
      p_worker_id: config.workerId,
      p_duration_seconds: probe.durationSeconds,
      p_width: probe.width,
      p_height: probe.height,
      p_fps: probe.fps,
      p_probe: probe,
    });
    if (completeError) throw new Error(`Could not complete probe: ${completeError.message}`);

    log("analyzer.probed", {
      videoId: row.id,
      durationSeconds: probe.durationSeconds,
      cuts: probe.cuts.length,
    });
    return { status: "probed" };
  } catch (err) {
    const message = safeMessage(err);
    try {
      await db.rpc("fail_reference_video", { p_video_id: row.id, p_error: message });
    } catch {
      // best effort — the claim lock is released on the next poll regardless
    }
    log("analyzer.failed", { videoId: row.id, error: message });
    return { status: "failed" };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Polls for reference videos until `signal` aborts. Processes one at a time. */
export async function runAnalyzer(
  db: SupabaseClient,
  config: WorkerConfig,
  log: Log,
  signal: AbortSignal,
): Promise<void> {
  log("analyzer.started", { workerId: config.workerId });
  while (!signal.aborted) {
    let outcome: { status: "idle" | "probed" | "failed" };
    try {
      outcome = await processNextReference(db, config, log);
    } catch (error) {
      log("analyzer.error", { error: safeMessage(error) });
      outcome = { status: "idle" };
    }
    if (outcome.status === "idle" && !signal.aborted) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, config.pollIntervalMs);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve(undefined);
          },
          { once: true },
        );
      });
    }
  }
  log("analyzer.stopped", { workerId: config.workerId });
}
