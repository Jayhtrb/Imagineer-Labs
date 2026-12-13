import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertBrowserScene } from "@imagineer/scene-core";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Config } from "./config";
import { renderBrowserScene, BrowserRenderError } from "./render";

export const BROWSER_RENDERS_BUCKET = "browser-renders";

interface ClaimedJob {
  id: string;
  workspace_id: string;
  scene_html: string;
  width: number;
  height: number;
  fps: number;
  duration_in_frames: number;
}

/** Claims one queued browser render job. Returns null when queue is empty. */
async function claimJob(db: SupabaseClient): Promise<ClaimedJob | null> {
  const { data, error } = await db.rpc("claim_browser_render_job", {
    p_worker_id: process.env.WORKER_ID ?? "browser-renderer",
  });
  if (error) throw new Error(`Failed to claim browser render job: ${error.message}`);
  return (data as ClaimedJob[] | null)?.[0] ?? null;
}

async function markDone(
  db: SupabaseClient,
  jobId: string,
  storagePath: string,
): Promise<void> {
  const { error } = await db
    .from("browser_render_jobs")
    .update({ status: "done", storage_path: storagePath, finished_at: new Date().toISOString() })
    .eq("id", jobId);
  if (error) throw new Error(`Failed to mark job done: ${error.message}`);
}

async function markFailed(
  db: SupabaseClient,
  jobId: string,
  errorMessage: string,
): Promise<void> {
  await db
    .from("browser_render_jobs")
    .update({ status: "failed", error: errorMessage.slice(0, 2000), finished_at: new Date().toISOString() })
    .eq("id", jobId);
}

/** Processes one browser render job end-to-end. */
export async function processJob(
  db: SupabaseClient,
  job: ClaimedJob,
  config: Config,
): Promise<void> {
  const scene = assertBrowserScene({
    html: job.scene_html,
    width: job.width,
    height: job.height,
    fps: job.fps,
    durationInFrames: job.duration_in_frames,
  });

  const workDir = await mkdtemp(join(tmpdir(), "browser-render-"));
  const outputPath = join(workDir, "output.mp4");

  try {
    const result = await renderBrowserScene({
      scene,
      output: outputPath,
      ffmpegPath: config.FFMPEG_PATH,
      chromiumPath: config.CHROMIUM_PATH,
      onProgress: ({ frame, totalFrames }) => {
        if (frame % 30 === 0 || frame === totalFrames) {
          console.log(`[job:${job.id}] frame ${frame}/${totalFrames}`);
        }
      },
    });

    // Upload to Supabase storage
    const { readFile } = await import("node:fs/promises");
    const mp4 = await readFile(outputPath);
    const storagePath = `${job.workspace_id}/${job.id}.mp4`;

    const { error: uploadError } = await db.storage
      .from(BROWSER_RENDERS_BUCKET)
      .upload(storagePath, mp4, { contentType: "video/mp4", upsert: true });

    if (uploadError) {
      throw new Error(`Storage upload failed: ${uploadError.message}`);
    }

    await markDone(db, job.id, storagePath);
    console.log(
      `[job:${job.id}] done — ${result.frames} frames, ${result.durationSeconds.toFixed(1)}s, ${result.renderMs}ms`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isPermanent = err instanceof BrowserRenderError;
    console.error(`[job:${job.id}] ${isPermanent ? "failed" : "error"}: ${message}`);
    await markFailed(db, job.id, message);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
