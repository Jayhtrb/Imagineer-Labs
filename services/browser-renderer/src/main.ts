import { createClient } from "@supabase/supabase-js";
import { loadConfig } from "./config";
import { processJob, type ClaimedJob } from "./worker";

async function run(): Promise<void> {
  const config = loadConfig();
  const db = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });

  console.log("Browser renderer started.");

  // Single-job polling loop; the queue is the concurrency boundary.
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

      const job = (data as unknown[] | null)?.[0] as ClaimedJob | undefined;

      if (!job) {
        await sleep(config.POLL_INTERVAL_MS);
        continue;
      }

      console.log(`[job:${job.id}] claimed (${job.engine ?? "browser_scene"})`);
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
