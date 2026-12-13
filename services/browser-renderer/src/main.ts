import { createClient } from "@supabase/supabase-js";
import { loadConfig } from "./config";
import { processJob } from "./worker";

async function run(): Promise<void> {
  const config = loadConfig();
  const db = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });

  console.log("Browser renderer started.");

  // Simple single-job polling loop — extend to concurrency > 1 as needed.
  while (true) {
    try {
      const { data, error } = await db.rpc("claim_browser_render_job", {
        p_worker_id: process.env.WORKER_ID ?? "browser-renderer",
      });

      if (error) {
        console.error("claim error:", error.message);
        await sleep(config.POLL_INTERVAL_MS);
        continue;
      }

      const job = (data as unknown[] | null)?.[0] as
        | {
            id: string;
            workspace_id: string;
            scene_html: string;
            width: number;
            height: number;
            fps: number;
            duration_in_frames: number;
          }
        | undefined;

      if (!job) {
        await sleep(config.POLL_INTERVAL_MS);
        continue;
      }

      console.log(`[job:${job.id}] claimed`);
      await processJob(db, job, config);
    } catch (err) {
      console.error("Unhandled error in poll loop:", err);
      await sleep(config.POLL_INTERVAL_MS);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

run().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
