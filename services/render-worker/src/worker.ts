import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCompositionDuration, parseComposition, toWebVtt } from "@imagineer/video-core";
import { AssetError, renderStill, renderVideo, RenderError } from "@imagineer/video-renderer";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkerConfig } from "./config";
import { probeRenderedOutput } from "./probe";
import { audioProbeFailure, validateAudioIntegrity } from "./audio-integrity";
import {
  extractQaFramePng,
  validateVisualIntegrity,
  visualProbeFailure,
  type VisualFrameSample,
} from "./visual-integrity";
import { assembleMixedVideo, MixedAssemblyError } from "./mixed-assembly";

export const RENDERS_BUCKET = "renders";
export const VOICE_BUCKET = "voice";
export const ASSETS_BUCKET = "assets";
/** Bucket holding full-size QA stills for the delivery-QA vision critique. */
export const QA_FRAMES_BUCKET = "browser-renders";
/** Maximum number of QA stills exported from the final video per job. */
export const QA_FRAME_LIMIT = 5;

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

/**
 * Loads a library image for a render job. The worker uses the service role, so
 * every rule is enforced here: the asset must belong to the job's workspace,
 * be ready and integrity-verified, match the composition's pinned SHA-256, and
 * be approved (an approved/attached generated candidate, or a member's upload).
 * Bytes come only from the private bucket path recorded on the asset row —
 * never from a URL in the composition. The renderer re-hashes the bytes.
 */
export function libraryImageResolverFor(db: SupabaseClient, workspaceId: string) {
  return async (asset: { libraryAssetId: string; sha256: string }): Promise<Buffer> => {
    const unavailable = (why: string) =>
      new AssetError(`Library image ${asset.libraryAssetId} ${why}.`);
    const { data, error } = await db
      .from("assets")
      .select("workspace_id, status, origin, sha256, storage_path, verified_at")
      .eq("id", asset.libraryAssetId)
      .maybeSingle();
    if (error) throw new Error(`Could not look up library image: ${error.message}`);
    if (!data || data.workspace_id !== workspaceId)
      throw unavailable("is not available to this workspace");
    if (data.status !== "ready" || !data.verified_at)
      throw unavailable("is not ready or has not passed integrity verification");
    if (data.sha256 !== asset.sha256)
      throw unavailable("does not match the version this composition references");
    if (data.origin === "generated") {
      const { data: approved, error: approvalError } = await db
        .from("visual_assets")
        .select("id")
        .eq("asset_id", asset.libraryAssetId)
        .eq("workspace_id", workspaceId)
        .in("status", ["approved", "attached"])
        .limit(1);
      if (approvalError) throw new Error(`Could not check approval: ${approvalError.message}`);
      if (!approved?.length) throw unavailable("has not been approved");
    }
    const { data: blob, error: downloadError } = await db.storage
      .from(ASSETS_BUCKET)
      .download(data.storage_path);
    if (downloadError || !blob)
      throw unavailable(`could not be read from storage (${downloadError?.message ?? "empty"})`);
    return Buffer.from(await blob.arrayBuffer());
  };
}

export interface ClaimedJob {
  id: string;
  workspace_id: string;
  spec: unknown;
  attempts: number;
  assembly?: unknown;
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

/**
 * Exports up to QA_FRAME_LIMIT small PNG stills (longest edge 960) from the
 * final video at the visual-integrity sample frame times (`frame / fps`),
 * uploads them to the browser-renders bucket at
 * `${workspace_id}/qa-${job.id}-f${index}.png`, and attaches
 * `storageBucket` + `storagePath` to the matching visualIntegrity.frames
 * entries. QA downloads these for vision critique.
 *
 * Failure tolerant by design: each frame is exported/uploaded independently
 * and a failure is logged as a warning while the frame simply keeps no
 * storage fields. This function never fails the render (the caller also
 * catches unexpected errors such as a workDir write failure).
 */
async function attachQaFrames(options: {
  db: SupabaseClient;
  job: Pick<ClaimedJob, "id" | "workspace_id">;
  workDir: string;
  outputFile: string;
  fps: number;
  ffmpegPath?: string;
  signal?: AbortSignal;
  frames: VisualFrameSample[];
  log: Log;
}): Promise<number> {
  const targets = options.frames.slice(0, QA_FRAME_LIMIT);
  if (targets.length === 0) return 0;
  const qaDir = join(options.workDir, "qa-frames");
  await mkdir(qaDir, { recursive: true });
  const storage = options.db.storage.from(QA_FRAMES_BUCKET);
  let attached = 0;
  await Promise.all(
    targets.map(async (frame) => {
      try {
        const seconds = frame.frame / options.fps;
        const png = await extractQaFramePng(options.outputFile, seconds, {
          ffmpegPath: options.ffmpegPath,
          signal: options.signal,
        });
        await writeFile(join(qaDir, `qa-f${frame.index}.png`), png);
        const storagePath = `${options.job.workspace_id}/qa-${options.job.id}-f${frame.index}.png`;
        const { error } = await storage.upload(storagePath, png, {
          contentType: "image/png",
          upsert: true,
        });
        if (error) throw new Error(error.message);
        frame.storageBucket = QA_FRAMES_BUCKET;
        frame.storagePath = storagePath;
        attached += 1;
      } catch (error) {
        // Warning only: QA missing one still is better than failing a render.
        options.log("render.qa_frame_failed", {
          jobId: options.job.id,
          frameIndex: frame.index,
          error: safeMessage(error),
        });
      }
    }),
  );
  return attached;
}

/** Errors in the user's composition will fail again — don't retry them. */
function isPermanent(error: unknown): boolean {
  return (
    error instanceof AssetError ||
    error instanceof MixedAssemblyError ||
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

    const assets = {
      allowedHosts: config.assetHosts,
      resolveVoiceAsset: voiceResolverFor(db, job.workspace_id),
      resolveLibraryImage: libraryImageResolverFor(db, job.workspace_id),
    };
    let lastBeat = 0;
    let beat: Promise<void> = Promise.resolve();
    const result = await renderVideo({
      composition,
      output: file,
      ffmpegPath: config.ffmpegPath,
      assets,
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
    let outputFile = file;
    let totalRenderMs = result.renderMs;
    if (job.assembly) {
      const assembled = await assembleMixedVideo({
        db,
        workspaceId: job.workspace_id,
        baseFile: file,
        assembly: job.assembly,
        workDir,
        ffmpegPath: config.ffmpegPath,
        jobWidth: composition.width,
        jobHeight: composition.height,
        jobFps: composition.fps,
        jobDurationInFrames: getCompositionDuration(composition),
        signal: controller.signal,
      });
      outputFile = assembled.path;
      totalRenderMs += assembled.renderMs;
      log("render.assembled", {
        jobId: job.id,
        clipsUsed: assembled.clipsUsed,
        durationSeconds: assembled.probe.durationSeconds,
      });
    }
    const video = await readFile(outputFile);
    // Actual output validation: probe the final MP4 (mixed assembly included)
    // before publishing it.
    const mediaProbe = await probeRenderedOutput(outputFile, config.ffmpegPath);
    // Audio/visual integrity findings are recorded inside media_probe, never
    // used to fail the render: the delivery QA gate decides what to reject.
    // Probe exceptions become ok:false result entries rather than crashing the
    // job, so integrity must not change render success/upload semantics.
    const [audioIntegrity, visualIntegrity] = await Promise.all([
      validateAudioIntegrity(outputFile, {
        composition,
        ffmpegPath: config.ffmpegPath,
        signal: controller.signal,
      }).catch((error: unknown) => audioProbeFailure(error, composition)),
      validateVisualIntegrity(outputFile, {
        ffmpegPath: config.ffmpegPath,
        signal: controller.signal,
      }).catch((error: unknown) => visualProbeFailure(error)),
    ]);
    // QA vision stills: export small PNGs at the visual sample frame times and
    // attach their storage location to visualIntegrity.frames BEFORE the probe
    // is stored. Any failure here is a warning and the render continues.
    let qaFramesAttached = 0;
    try {
      qaFramesAttached = await attachQaFrames({
        db,
        job,
        workDir,
        outputFile,
        fps: composition.fps,
        ffmpegPath: config.ffmpegPath,
        signal: controller.signal,
        frames: visualIntegrity.frames,
        log,
      });
    } catch (error) {
      log("render.qa_frame_failed", { jobId: job.id, error: safeMessage(error) });
    }
    const finalProbe = {
      ...mediaProbe,
      audioIntegrity,
      visualIntegrity,
    };
    await upload(paths.video, video, "video/mp4");
    await upload(
      paths.poster,
      await renderStill({
        composition,
        frame: Math.floor(getCompositionDuration(composition) * 0.15),
        assets,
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
      p_render_ms: totalRenderMs,
    });
    if (completeError) throw new Error(`Could not complete job: ${completeError.message}`);
    if (completed === false) {
      log("render.discarded", { jobId: job.id });
      return { status: "canceled", jobId: job.id };
    }
    const { error: probeError } = await db
      .from("render_jobs")
      .update({ media_probe: finalProbe })
      .eq("id", job.id);
    if (probeError) log("render.probe_store_failed", { jobId: job.id, error: probeError.message });
    log("render.succeeded", {
      jobId: job.id,
      frames: result.frames,
      ms: totalRenderMs,
      bytes: video.length,
      probe: {
        durationSeconds: mediaProbe.durationSeconds,
        videoStreams: mediaProbe.videoStreams,
        audioStreams: mediaProbe.audioStreams,
        subtitleStreams: mediaProbe.subtitleStreams,
      },
      integrity: {
        audioOk: audioIntegrity.ok,
        audioErrors: audioIntegrity.errors.length,
        audioWarnings: audioIntegrity.warnings.length,
        visualOk: visualIntegrity.ok,
        visualErrors: visualIntegrity.errors.length,
        visualWarnings: visualIntegrity.warnings.length,
        qaFrames: qaFramesAttached,
      },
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
