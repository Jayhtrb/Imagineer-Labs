import { z } from "zod";

const configSchema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  FFMPEG_PATH: z.string().default("ffmpeg"),
  /**
   * Full path to the Chromium executable.
   * Defaults to the pre-installed Playwright Chromium in this container.
   */
  CHROMIUM_PATH: z.string().default("/opt/pw-browsers/chromium-1243/chrome-linux64/chrome"),
  /** How many render jobs to process in parallel. */
  CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  /** Polling interval in milliseconds when no jobs are queued. */
  POLL_INTERVAL_MS: z.coerce.number().int().min(500).default(5000),
  /** Hard upper bound for one render job. */
  RENDER_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(900_000),
  /** Path to the official HyperFrames CLI entry (or executable). */
  HYPERFRAMES_BIN: z.string().optional(),
  /** Headless Chromium binary used by HyperFrames. */
  HYPERFRAMES_BROWSER_PATH: z.string().optional(),
  /** Optional ffprobe path; defaults to FFPROBE_PATH / ffprobe. */
  FFPROBE_PATH: z.string().optional(),
  /** Vendored Explainer Video root (styles + core/runtime + minimal three). */
  EXPLAINER_VIDEO_ROOT: z.string().optional(),
  /** Force single-process Chromium (macOS agent sandbox fallback is automatic). */
  BROWSER_RENDER_SINGLE_PROCESS: z
    .enum(["true", "false", "1", "0"])
    .default("false")
    .transform((v) => v === "true" || v === "1"),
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
