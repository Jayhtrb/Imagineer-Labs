import { hostname } from "node:os";
import { z } from "zod";

const schema = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
  RENDER_WORKER_ID: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,100}$/)
    .optional(),
  RENDER_POLL_INTERVAL_MS: z.coerce.number().int().min(250).max(60_000).default(3000),
  RENDER_STALE_SECONDS: z.coerce.number().int().min(30).max(86_400).default(900),
  RENDER_ASSET_HOSTS: z.string().optional(),
  RENDER_PROBE_REFERENCES: z
    .enum(["true", "false", "1", "0"])
    .default("true")
    .transform((v) => v === "true" || v === "1"),
  RENDER_CONNECTORS: z
    .enum(["true", "false", "1", "0"])
    .default("true")
    .transform((v) => v === "true" || v === "1"),
  RENDER_CONNECTOR_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(120_000),
  RENDER_CONNECTOR_MAX_OUTPUT_BYTES: z.coerce
    .number()
    .int()
    .min(1_024)
    .max(104_857_600)
    .default(41_943_040),
  FFMPEG_PATH: z.string().optional(),
});

export interface WorkerConfig {
  supabaseUrl: string;
  serviceRoleKey: string;
  workerId: string;
  pollIntervalMs: number;
  staleSeconds: number;
  assetHosts: string[];
  probeReferences: boolean;
  connectors: boolean;
  connectorTimeoutMs: number;
  connectorMaxOutputBytes: number;
  ffmpegPath?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(
      `Invalid render worker configuration (${fields}). See services/render-worker/.env.example.`,
    );
  }
  const e = parsed.data;
  return {
    supabaseUrl: e.SUPABASE_URL,
    serviceRoleKey: e.SUPABASE_SERVICE_ROLE_KEY,
    workerId:
      e.RENDER_WORKER_ID ??
      `${hostname()
        .replace(/[^A-Za-z0-9._-]/g, "-")
        .slice(0, 80)}-${process.pid}`,
    pollIntervalMs: e.RENDER_POLL_INTERVAL_MS,
    staleSeconds: e.RENDER_STALE_SECONDS,
    assetHosts: (e.RENDER_ASSET_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean),
    probeReferences: e.RENDER_PROBE_REFERENCES,
    connectors: e.RENDER_CONNECTORS,
    connectorTimeoutMs: e.RENDER_CONNECTOR_TIMEOUT_MS,
    connectorMaxOutputBytes: e.RENDER_CONNECTOR_MAX_OUTPUT_BYTES,
    ffmpegPath: e.FFMPEG_PATH,
  };
}
