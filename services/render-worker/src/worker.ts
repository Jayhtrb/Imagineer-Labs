import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCompositionDuration, parseComposition, toWebVtt } from "@imagineer/video-core";
import { AssetError, renderStill, renderVideo, RenderError } from "@imagineer/video-renderer";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkerConfig } from "./config";

export const RENDERS_BUCKET = "renders";
export const VOICE_BUCKET = "voice";

/**
 * Loads a voice take for a render job. The worker uses the service role, so
 * tenant isolation is enforced here: the take must belong to the job's own
 * workspace and be finished — otherwise the render fails permanently.
 */
export function voiceResolverFor(db: SupabaseClient, workspaceId: string) {
  return async (asset: { generationId: string }): Promise<Buffer> => {
    const { data, error } = await db
      .from("voice_generations")
      .select("workspace_id, status, storage_path")
      .eq("id", asset.generationId)
      .maybeSingle();
    if (error) throw new Error(`Could not look up voice take: ${error.message}`);
    if (
      !data ||
      data.workspace_id !== workspaceId ||
      data.status !== "succeeded" ||
      !data.storage_path
    ) {
      throw new AssetError(`Voice take ${asset.generationId} is not available to this workspace.`);
    }
    const { data: blob, error: downloadError } = await db.storage
      .from(VOICE_BUCKET)
      .download(data.storage_path);
    if (downloadError || !blob)
      throw new Error(`Could not download voice take: ${downloadError?.message ?? "empty"}`);
    return Buffer.from(await blob.arrayBuffer());
  };
}

export interface ClaimedJob {
  id: string;
  workspace_id: string;
  spec: unknown;
  attempts: number;
}

export type JobOutcome =
  | { status: "idle" }
  | { status: "succeeded"; jobId: string; outputPath: string }
  | { status: "canceled"; jobId: string }
  | { status: "failed"; jobId: string; error: string; retried: boolean };

export type Log = (message: string, fields?: Record<string, unknown>) => void;

/** Object paths for a job's outputs. Everything lives under the workspace folder. */
export function outputPaths(job: Pick<ClaimedJob, "id" | "workspace_id">) {
  const base = `${job.workspace_id}/${job.id}`;
  return { video: `${base}.mp4`, poster: `${base}.png`, subtitles: `${base}.vtt` };
}

/** Errors in the user's composition will fail again — don't retry them. */
function isPermanent(error: unknown): boolean {
  return (
    error instanceof AssetError ||
    (error instanceof Error && error.message.startsWith("Invalid composition"))
  );
}

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/(eyJ[A-Za-z0-9_-]{10,}|sb_secret_[A-Za-z0-9_-]+)/g, "[redacted]")
    .slice(0, 900);
}

/**
 * Claims and processes at most one job. Returns what happened so the loop
 * (and tests) can react. Never throws for job-level failures.
 */
export async function processNextJob(
  db: SupabaseClient,
  config: Pick<WorkerConfig, "workerId" | "staleSeconds" | "assetHosts" | "ffmpegPath">,
  log: Log = () => {},
  shutdown?: AbortSignal,
): Promise<JobOutcome> {
  const { data, error } = await db.rpc("claim_render_job", {
    p_worker_id: config.workerId,
    p_stale_seconds: config.staleSeconds,
  });
  if (error) throw new Error(`Could not claim a render job: ${error.message}`);
  const job = (Array.isArray(data) ? data[0] : data) as ClaimedJob | undefined;
  if (!job) return { status: "idle" };

  log("render.claimed", { jobId: job.id, attempt: job.attempts });
  const controller = new AbortController();
  const onShutdown = () => controller.abort();
  shutdown?.addEventListener("abort", onShutdown, { once: true });
  const workDir = await mkdtemp(join(tmpdir(), "render-job-"));
  let canceled = false;

  try {
    const parsed = parseComposition(job.spec);
    if (!parsed.success) {
      throw new Error(
        `Invalid composition: ${parsed.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`,
      );
    }
    const composition = parsed.composition;
    const paths = outputPaths(job);
    const file = join(workDir, "output.mp4");

    let lastBeat = 0;
    let beat: Promise<void> = Promise.resolve();
    const result = await renderVideo({
      composition,
      output: file,
      ffmpegPath: config.ffmpegPath,
      assets: {
        allowedHosts: config.assetHosts,
        resolveVoiceAsset: voiceResolverFor(db, job.workspace_id),
      },
      signal: controller.signal,
      onProgress: ({ progress }) => {
        const now = Date.now();
        if (now - lastBeat < 1000 && progress < 1) return;
        lastBeat = now;
        // Heartbeat; a `false` answer means the job was canceled or reassigned.
        beat = beat.then(async () => {
          const { data: active } = await db.rpc("update_render_job_progress", {
            p_job_id: job.id,
            p_worker_id: config.workerId,
            p_progress: Math.min(0.97, progress * 0.97),
          });
          if (active === false) {
            canceled = true;
            controller.abort();
          }
        });
      },
    });
    await beat;

    const storage = db.storage.from(RENDERS_BUCKET);
    const upload = async (path: string, body: Buffer | string, contentType: string) => {
      const { error: uploadError } = await storage.upload(path, body, {
        contentType,
        upsert: true,
      });
      if (uploadError) throw new Error(`Upload failed for ${path}: ${uploadError.message}`);
    };
    const video = await readFile(file);
    await upload(paths.video, video, "video/mp4");
    await upload(
      paths.poster,
      await renderStill({
        composition,
        frame: Math.floor(getCompositionDuration(composition) * 0.15),
      }),
      "image/png",
    );
    if (composition.subtitles.length)
      await upload(paths.subtitles, toWebVtt(composition), "text/vtt");

    const { data: completed, error: completeError } = await db.rpc("complete_render_job", {
      p_job_id: job.id,
      p_worker_id: config.workerId,
      p_output_path: paths.video,
      p_output_bytes: video.length,
      p_render_ms: result.renderMs,
    });
    if (completeError) throw new Error(`Could not complete job: ${completeError.message}`);
    if (completed === false) {
      log("render.discarded", { jobId: job.id });
      return { status: "canceled", jobId: job.id };
    }
    log("render.succeeded", {
      jobId: job.id,
      frames: result.frames,
      ms: result.renderMs,
      bytes: video.length,
    });
    return { status: "succeeded", jobId: job.id, outputPath: paths.video };
  } catch (error) {
    if (canceled) {
      log("render.canceled", { jobId: job.id });
      return { status: "canceled", jobId: job.id };
    }
    const shuttingDown = shutdown?.aborted === true;
    const retry =
      shuttingDown ||
      (!isPermanent(error) && !(error instanceof RenderError && /canceled/.test(error.message)));
    const message = shuttingDown ? "Worker shut down; job requeued." : safeMessage(error);
    await db.rpc("fail_render_job", {
      p_job_id: job.id,
      p_worker_id: config.workerId,
      p_error: message,
      p_retry: retry,
    });
    log("render.failed", { jobId: job.id, error: message, retry });
    return { status: "failed", jobId: job.id, error: message, retried: retry };
  } finally {
    shutdown?.removeEventListener("abort", onShutdown);
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Polls for jobs until `signal` aborts. Processes one job at a time. */
export async function runWorker(
  db: SupabaseClient,
  config: WorkerConfig,
  log: Log,
  signal: AbortSignal,
): Promise<void> {
  log("worker.started", { workerId: config.workerId });
  while (!signal.aborted) {
    let outcome: JobOutcome;
    try {
      outcome = await processNextJob(db, config, log, signal);
    } catch (error) {
      log("worker.error", { error: safeMessage(error) });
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
  log("worker.stopped", { workerId: config.workerId });
}
