import { z } from "zod";

const configSchema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  FFMPEG_PATH: z.string().default("ffmpeg"),
  /**
   * Full path to the Chromium executable.
   * Defaults to the pre-installed Playwright Chromium in this container.
   */
  CHROMIUM_PATH: z
    .string()
    .default("/opt/pw-browsers/chromium-1243/chrome-linux64/chrome"),
  /** How many render jobs to process in parallel. */
  CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  /** Polling interval in milliseconds when no jobs are queued. */
  POLL_INTERVAL_MS: z.coerce.number().int().min(500).default(5000),
});

export type Config = z.output<typeof configSchema>;

export function loadConfig(): Config {
  const result = configSchema.safeParse(process.env);
  if (!result.success) {
    const missing = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Browser renderer misconfigured:\n${missing}`);
  }
  return result.data;
}
