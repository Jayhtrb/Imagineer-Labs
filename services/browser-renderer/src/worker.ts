import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertBrowserScene } from "@imagineer/scene-core";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Config } from "./config";
import { renderBrowserScene, BrowserRenderError } from "./render";
import { parseExplainerSpec, renderExplainerScene } from "./explainer";
import { renderHyperframes, HyperframesRenderError } from "./hyperframes";
import { captureStudioPreview } from "./preview";
import {
  PRIMARY_INSPECTION_RATIO,
  captureStudioInspection,
  type StudioInspectionDiagnostics,
  type StudioInspectionFrame,
} from "./inspect";
import { probeMedia } from "./probe";

export const BROWSER_RENDERS_BUCKET = "browser-renders";

export type BrowserRenderEngine =
  "browser_scene" | "hyperframes" | "studio_preview" | "studio_inspect";

/** Primary (middle) frame: the sampled frame whose ratio is nearest ~35%. */
function primaryInspectionFrame(frames: StudioInspectionFrame[]): StudioInspectionFrame {
  const first = frames[0];
  if (!first) throw new BrowserRenderError("Studio inspection produced no frames.");
  let primary = first;
  for (const frame of frames) {
    if (
      Math.abs(frame.ratio - PRIMARY_INSPECTION_RATIO) <
      Math.abs(primary.ratio - PRIMARY_INSPECTION_RATIO)
    ) {
      primary = frame;
    }
  }
  return primary;
}

export interface ClaimedJob {
  id: string;
  workspace_id: string;
  scene_html: string;
  width: number;
  height: number;
  fps: number;
  duration_in_frames: number;
  engine?: string | null;
  production_run_id?: string | null;
  production_stage_id?: string | null;
}

async function markDone(
  db: SupabaseClient,
  jobId: string,
  storagePath: string,
  mediaProbe: unknown,
): Promise<void> {
  const { error } = await db
    .from("browser_render_jobs")
    .update({
      status: "done",
      storage_path: storagePath,
      progress: 1,
      media_probe: mediaProbe,
      finished_at: new Date().toISOString(),
      error: null,
    })
    .eq("id", jobId);
  if (error) throw new Error(`Failed to mark job done: ${error.message}`);
}

async function markFailed(db: SupabaseClient, jobId: string, errorMessage: string): Promise<void> {
  await db
    .from("browser_render_jobs")
    .update({
      status: "failed",
      error: errorMessage.slice(0, 2000),
      finished_at: new Date().toISOString(),
    })
    .eq("id", jobId);
}

/** Processes one browser render job end-to-end. */
export async function processJob(
  db: SupabaseClient,
  job: ClaimedJob,
  config: Config,
): Promise<void> {
  const engine: BrowserRenderEngine =
    job.engine === "hyperframes"
      ? "hyperframes"
      : job.engine === "studio_preview"
        ? "studio_preview"
        : job.engine === "studio_inspect"
          ? "studio_inspect"
          : "browser_scene";
  const scene = assertBrowserScene({
    html: job.scene_html,
    width: job.width,
    height: job.height,
    fps: job.fps,
    durationInFrames: job.duration_in_frames,
  });

  const workDir = await mkdtemp(join(tmpdir(), "browser-render-"));
  const outputPath = join(workDir, "output.mp4");
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, config.RENDER_TIMEOUT_MS);
  let lastProgressWrite = 0;
  let lastCancelCheck = 0;
  let canceledByRun = false;

  const checkRunCanceled = async (): Promise<boolean> => {
    if (!job.production_run_id) return false;
    const now = Date.now();
    if (now - lastCancelCheck < 1000) return canceledByRun;
    lastCancelCheck = now;
    const { data } = await db
      .from("production_runs")
      .select("status")
      .eq("id", job.production_run_id)
      .maybeSingle();
    if (data && (data.status === "canceled" || data.status === "failed")) {
      canceledByRun = true;
      controller.abort();
    }
    return canceledByRun;
  };

  // Poll the production run's status even while a long subprocess (e.g.
  // HyperFrames) is rendering, so cancellation reaches it promptly.
  const cancelTimer = setInterval(() => {
    void checkRunCanceled();
  }, 1000);

  const reportProgress = (progress: number): void => {
    void (async () => {
      if (await checkRunCanceled()) return;
      const now = Date.now();
      if (now - lastProgressWrite < 700 && progress < 1) return;
      lastProgressWrite = now;
      await db
        .from("browser_render_jobs")
        .update({
          progress: Math.min(0.98, Math.max(0, progress)),
          heartbeat_at: new Date().toISOString(),
        })
        .eq("id", job.id);
    })().catch(() => {});
  };

  try {
    if (engine === "studio_preview") {
      // Studio preview: one PNG screenshot + diagnostics, never a video. No
      // MP4 encode, no ffprobe/duration validation — the job is accepted with
      // the diagnostics payload so the AI agent can inspect/repair the scene
      // (including when the scene reported page/runtime errors or is blank).
      const preview = await captureStudioPreview({
        scene,
        ffmpegPath: config.FFMPEG_PATH,
        chromiumPath: config.CHROMIUM_PATH,
        signal: controller.signal,
        singleProcess: config.BROWSER_RENDER_SINGLE_PROCESS,
      });
      // The timer / production-run cancellation aborts the controller; do not
      // accept a preview captured after the job was canceled or timed out.
      if (controller.signal.aborted) {
        throw new BrowserRenderError("Preview capture did not finish in time.");
      }

      const storagePath = `${job.workspace_id}/${job.id}.png`;
      const { error: uploadError } = await db.storage
        .from(BROWSER_RENDERS_BUCKET)
        .upload(storagePath, preview.png, { contentType: "image/png", upsert: true });
      if (uploadError) throw new Error(`Storage upload failed: ${uploadError.message}`);

      const mediaProbe = { kind: "studio_preview" as const, ...preview.diagnostics };
      await markDone(db, job.id, storagePath, mediaProbe);
      console.log(
        `[job:${job.id}] studio_preview done — ${preview.diagnostics.width}x${preview.diagnostics.height} frame ${preview.diagnostics.previewFrame} (${preview.diagnostics.previewFrame / scene.fps}s), nonBlank=${preview.diagnostics.nonBlank}, ok=${preview.diagnostics.ok}, ${preview.png.length} bytes`,
      );
      return;
    }

    if (engine === "studio_inspect") {
      // Studio inspection: multi-frame scene-aware visual inspection. Each
      // sampled milestone frame is uploaded as its own PNG; the primary
      // (middle, ~35%) frame becomes the job's storage_path. No MP4 encode and
      // no ffprobe/duration validation — scene defects are reported in
      // media_probe (`ok:false` + defects) and the job still succeeds so the
      // AI agent/QA can inspect and repair the scene.
      const inspection = await captureStudioInspection({
        scene,
        ffmpegPath: config.FFMPEG_PATH,
        chromiumPath: config.CHROMIUM_PATH,
        signal: controller.signal,
        singleProcess: config.BROWSER_RENDER_SINGLE_PROCESS,
      });
      if (controller.signal.aborted) {
        throw new BrowserRenderError("Inspection did not finish in time.");
      }
      if (inspection.pngs.length !== inspection.diagnostics.frames.length) {
        throw new BrowserRenderError(
          `Inspection produced ${inspection.pngs.length} PNG(s) for ${inspection.diagnostics.frames.length} frame(s).`,
        );
      }

      const uploadedPaths: string[] = [];
      for (let i = 0; i < inspection.diagnostics.frames.length; i++) {
        const frame = inspection.diagnostics.frames[i];
        const png = inspection.pngs[i];
        if (!frame || !png) {
          throw new BrowserRenderError(`Inspection PNG missing for frame ${i}.`);
        }
        // Do not upload anything once the job has been canceled/timed out.
        if (controller.signal.aborted) {
          throw new BrowserRenderError("Inspection did not finish in time.");
        }
        const framePath = `${job.workspace_id}/${job.id}-f${frame.index}.png`;
        const { error: uploadError } = await db.storage
          .from(BROWSER_RENDERS_BUCKET)
          .upload(framePath, png, { contentType: "image/png", upsert: true });
        if (uploadError) {
          throw new Error(`Storage upload failed: ${uploadError.message}`);
        }
        frame.storagePath = framePath;
        uploadedPaths.push(framePath);
      }
      if (controller.signal.aborted) {
        throw new BrowserRenderError("Inspection did not finish in time.");
      }

      const primary = primaryInspectionFrame(inspection.diagnostics.frames);
      const primaryPath = primary.storagePath;
      if (!primaryPath) {
        throw new BrowserRenderError("Primary inspection frame was not uploaded.");
      }
      const diagnostics: StudioInspectionDiagnostics = inspection.diagnostics;
      await markDone(db, job.id, primaryPath, { ...diagnostics });
      const errorCount = diagnostics.defects.filter((defect) => defect.severity === "error").length;
      console.log(
        `[job:${job.id}] studio_inspect done — ${scene.width}x${scene.height}, ${diagnostics.frames.length} frame(s) [${diagnostics.frames
          .map((frame) => `f${frame.frame}@${Math.round(frame.ratio * 100)}%`)
          .join(
            ", ",
          )}], primary ${primaryPath}, ok=${diagnostics.ok}, defects=${diagnostics.defects.length} (${errorCount} errors), ${uploadedPaths.length} PNG(s)`,
      );
      return;
    }

    let renderMs: number;
    const explainerSpec = parseExplainerSpec(scene.html);
    if (engine === "hyperframes") {
      const result = await renderHyperframes({
        html: scene.html,
        workDir,
        output: outputPath,
        fps: scene.fps,
        config,
        signal: controller.signal,
        onProgress: reportProgress,
      });
      renderMs = result.renderMs;
    } else if (explainerSpec) {
      const result = await renderExplainerScene({
        spec: explainerSpec,
        width: scene.width,
        height: scene.height,
        fps: scene.fps,
        durationInFrames: scene.durationInFrames,
        output: outputPath,
        ffmpegPath: config.FFMPEG_PATH,
        chromiumPath: config.CHROMIUM_PATH,
        signal: controller.signal,
        singleProcess: config.BROWSER_RENDER_SINGLE_PROCESS,
        onProgress: ({ frame, totalFrames }) => {
          if (frame % 10 === 0 || frame === totalFrames) {
            console.log(`[job:${job.id}] explainer frame ${frame}/${totalFrames}`);
          }
          reportProgress(frame / totalFrames);
        },
      });
      renderMs = result.renderMs;
    } else {
      const result = await renderBrowserScene({
        scene,
        output: outputPath,
        ffmpegPath: config.FFMPEG_PATH,
        chromiumPath: config.CHROMIUM_PATH,
        signal: controller.signal,
        singleProcess: config.BROWSER_RENDER_SINGLE_PROCESS,
        onProgress: ({ frame, totalFrames }) => {
          if (frame % 10 === 0 || frame === totalFrames) {
            console.log(`[job:${job.id}] frame ${frame}/${totalFrames}`);
          }
          reportProgress(frame / totalFrames);
        },
      });
      renderMs = result.renderMs;
    }

    // Validate the produced media before accepting it: dimensions, fps, stream
    // count and duration must match the requested scene.
    const mediaProbe = await probeMedia(
      outputPath,
      config.FFPROBE_PATH ?? process.env.FFPROBE_PATH ?? "ffprobe",
    );
    const expectedDuration = scene.durationInFrames / scene.fps;
    const durationDrift = Math.abs(mediaProbe.durationSeconds - expectedDuration);
    if (
      mediaProbe.width !== scene.width ||
      mediaProbe.height !== scene.height ||
      Math.abs(mediaProbe.fps - scene.fps) > 0.05 ||
      mediaProbe.videoStreams < 1 ||
      durationDrift > Math.max(0.2, 2 / scene.fps)
    ) {
      throw new Error(
        `Rendered media validation failed: probed ${mediaProbe.width}x${mediaProbe.height} ${mediaProbe.fps}fps ${mediaProbe.durationSeconds.toFixed(3)}s, expected ${scene.width}x${scene.height} ${scene.fps}fps ${expectedDuration.toFixed(3)}s.`,
      );
    }

    const mp4 = await readFile(outputPath);
    const storagePath = `${job.workspace_id}/${job.id}.mp4`;
    const { error: uploadError } = await db.storage
      .from(BROWSER_RENDERS_BUCKET)
      .upload(storagePath, mp4, { contentType: "video/mp4", upsert: true });
    if (uploadError) throw new Error(`Storage upload failed: ${uploadError.message}`);

    await markDone(db, job.id, storagePath, mediaProbe);
    console.log(
      `[job:${job.id}] ${engine} done — ${scene.durationInFrames} frames, ${mediaProbe.durationSeconds.toFixed(3)}s, ${renderMs}ms, ${mp4.length} bytes`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const canceled = controller.signal.aborted && !timedOut;
    const finalMessage = canceled
      ? canceledByRun
        ? `Canceled because the production run was canceled.`
        : "Render canceled."
      : timedOut
        ? `Render timed out after ${Math.round(config.RENDER_TIMEOUT_MS / 1000)}s.`
        : message;
    const permanent =
      err instanceof BrowserRenderError ||
      err instanceof HyperframesRenderError ||
      canceled ||
      timedOut ||
      /validation failed/i.test(message);
    console.error(`[job:${job.id}] ${permanent ? "failed" : "error"}: ${finalMessage}`);
    await markFailed(db, job.id, finalMessage);
  } finally {
    clearTimeout(timer);
    clearInterval(cancelTimer);
    await rm(workDir, { recursive: true, force: true });
  }
}
