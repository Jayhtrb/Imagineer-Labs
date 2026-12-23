import type { BrowserStudioFiles } from "./html";

export type StudioControlMode = "ai" | "manual";
export type StudioVersionSource = "template" | "ai" | "ai_repair" | "manual";

export interface StudioProjectRow {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  brief: string;
  kind: string;
  template_id: string | null;
  control_mode: StudioControlMode;
  status: "draft" | "ready" | "archived";
  current_version_id: string | null;
  metadata: Record<string, unknown>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface StudioVersionRow {
  id: string;
  project_id: string;
  workspace_id: string;
  version_number: number;
  label: string;
  source: StudioVersionSource;
  parent_version_id: string | null;
  title: string;
  subtitle: string;
  files: BrowserStudioFiles;
  packages: string[];
  data: Record<string, unknown>;
  width: number;
  height: number;
  fps: number;
  duration_seconds: number;
  frame_count: number;
  preview_job_id: string | null;
  preview_storage_path: string | null;
  preview_status: "none" | "queued" | "rendering" | "done" | "failed";
  diagnostics: StudioDiagnostics | null;
  inspected_at: string | null;
  render_job_id: string | null;
  clip_storage_path: string | null;
  clip_status: "none" | "queued" | "rendering" | "done" | "failed";
  clip_media_probe: Record<string, unknown> | null;
  created_by: string | null;
  created_at: string;
}

export interface StudioInspectionFrameLite {
  index?: number;
  ratio?: number;
  frame?: number;
  seconds?: number;
  pngBytes?: number;
  meanLuma?: number | null;
  lumaStdDev?: number | null;
  nonBlank?: boolean;
  domText?: string;
  elementCount?: number;
  canvasCount?: number;
  pageErrors?: string[];
  runtimeError?: string | null;
  diffFromPrevious?: number | null;
  ok?: boolean;
  analysisError?: string | null;
  storagePath?: string;
  textMetrics?: {
    overflowCount?: number;
    offscreenCount?: number;
    tinyCount?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface StudioDiagnostics {
  ok?: boolean;
  kind?: string;
  width?: number;
  height?: number;
  fps?: number;
  durationInFrames?: number;
  previewFrame?: number;
  bytes?: number;
  nonBlank?: boolean;
  meanLuma?: number;
  lumaStdDev?: number;
  pageErrors?: string[];
  runtimeError?: string | null;
  domText?: string;
  elementCount?: number;
  canvasCount?: number;
  analysisError?: string | null;
  /** Wave 1.3 multi-frame studio_inspect diagnostics. */
  frames?: StudioInspectionFrameLite[];
  motion?: {
    progressed?: boolean;
    maxDiff?: number;
    minDiff?: number;
    identicalPairs?: number;
    pairDiffs?: number[];
    applicable?: boolean;
    threshold?: number;
  };
  text?: {
    overflowCount?: number;
    offscreenCount?: number;
    tinyCount?: number;
    tinyErrorCount?: number;
    tinyWarningCount?: number;
    issues?: string[];
  };
  defects?: Array<{
    code?: string;
    severity?: "error" | "warning";
    frame?: number;
    ratio?: number;
    message?: string;
    detail?: Record<string, unknown>;
  }>;
  summary?: string;
  jobId?: string;
  storagePath?: string;
  [key: string]: unknown;
}

export interface StudioProjectBundle {
  project: StudioProjectRow;
  versions: StudioVersionRow[];
  currentVersion: StudioVersionRow | null;
}

export interface StudioAgentRunRow {
  id: string;
  project_id: string;
  workspace_id: string;
  version_id: string | null;
  mode: string;
  status: string;
  prompt: string;
  report: string;
  model: string | null;
  provider: string | null;
  attempts: number;
  usage: unknown[];
  cost_usd: number | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export class BrowserStudioError extends Error {
  readonly retryable: boolean;
  readonly code: string;
  constructor(message: string, retryable = false, code = "browser_studio_error") {
    super(message);
    this.name = "BrowserStudioError";
    this.retryable = retryable;
    this.code = code;
  }
}

/**
 * PostgreSQL jsonb rejects NUL (\u0000) and LLM output can contain lone
 * surrogates. Normalise assistant-derived project/audit text before it is
 * persisted so generation cannot fail after the browser already accepted it.
 */
export function sanitizeStudioText(value: string): string {
  return String(value)
    .replace(/\u0000/g, "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
}

export function sanitizeJsonValue(value: unknown): unknown {
  if (typeof value === "string") return sanitizeStudioText(value);
  if (Array.isArray(value)) return value.map(sanitizeJsonValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[sanitizeStudioText(key)] = sanitizeJsonValue(item);
    }
    return out;
  }
  return value;
}
