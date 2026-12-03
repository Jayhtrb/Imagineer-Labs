import "server-only";

import { extractJson } from "@imagineer/director";
import { getAdapter, type ChatContentPart, type ProviderId } from "@imagineer/providers";
import { z } from "zod";
import { unlockConnection } from "@/lib/api-hub/service";
import type { Json } from "@/lib/supabase/database.types";
import { AnalyzerError, loadReferenceVideo, REFERENCES_BUCKET, type DB } from "./service";

/**
 * Vision pass over a reference video's keyframes. The worker extracts small
 * JPEG frames with ffmpeg; here we send them to an image-capable model and ask
 * it to describe the actual animation language (motion, transitions, type,
 * colour, pacing) and whether it looks like a code/composition render or a
 * generative-video tool. Results are stored on the reference video and folded
 * into the absorbed skill.
 */

export const visionAnalysisSchema = z.object({
  animation_style: z.string().max(2000),
  motion: z.array(z.string().max(400)).max(20).default([]),
  transitions: z.array(z.string().max(400)).max(20).default([]),
  typography: z.string().max(2000).default(""),
  color: z.string().max(2000).default(""),
  pacing: z.string().max(2000).default(""),
  likely_tool: z.enum(["code_composition", "ai_video", "hybrid", "unknown"]).default("unknown"),
  tool_reason: z.string().max(2000).default(""),
  reusable_recipe: z.array(z.string().max(400)).max(20).default([]),
  confidence: z.number().min(0).max(1).default(0.5),
});

export type VisionAnalysis = z.infer<typeof visionAnalysisSchema>;

const SYSTEM = [
  "You are a motion designer and video reverse-engineer.",
  "You receive representative frames from one short video, in order, with their timestamps.",
  "Analyze the ACTUAL animation and production style visible in the frames.",
  "Decide whether it most likely came from a code/composition pipeline (e.g. React/remotion-style animation, motion graphics, SVG/canvas, kinetic type, data-driven scenes) versus a generative AI video tool (e.g. AI-generated footage, image-to-video, synthetic scenes), or a hybrid.",
  "Be concrete and reusable: describe motion curves, camera/layer moves, transitions, text animation, colour, pacing and layout.",
  "Respond with a single JSON object and nothing else, using exactly these keys:",
  '{"animation_style":string,"motion":string[],"transitions":string[],"typography":string,"color":string,"pacing":string,"likely_tool":"code_composition"|"ai_video"|"hybrid"|"unknown","tool_reason":string,"reusable_recipe":string[],"confidence":number}',
].join("\n");

interface Keyframe {
  path: string;
  at: number;
}

function parseKeyframes(value: Json | null): Keyframe[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const record = item as Record<string, unknown>;
      const path = typeof record.path === "string" ? record.path : null;
      const at = typeof record.at === "number" ? record.at : 0;
      return path ? { path, at } : null;
    })
    .filter((v): v is Keyframe => v !== null);
}

const VISION_PATTERNS = [
  /gpt-4o/i,
  /gpt-4\.1/i,
  /gpt-5/i,
  /^o[34]/i,
  /gemini-2\.[0-9]+-(flash|pro)/i,
  /gemini-3/i,
  /gemini-1\.5/i,
  /claude-3/i,
  /claude-4/i,
  /claude-(sonnet|opus)/i,
];

const PROVIDER_ORDER: ProviderId[] = ["openai", "gemini", "anthropic"];

interface ModelChoice {
  credentialId: string;
  model: string;
  provider: ProviderId;
}

async function pickVisionModel(db: DB, workspaceId: string): Promise<ModelChoice | null> {
  const [{ data: connections }, { data: models }] = await Promise.all([
    db.from("api_credentials").select("id, provider").eq("workspace_id", workspaceId),
    db
      .from("api_credential_models")
      .select("credential_id, model_id")
      .eq("workspace_id", workspaceId)
      .limit(5000),
  ]);
  const providerByConnection = new Map(
    (connections ?? []).map((c) => [c.id, c.provider as ProviderId]),
  );
  const candidates: ModelChoice[] = [];
  for (const row of models ?? []) {
    const provider = providerByConnection.get(row.credential_id);
    if (!provider) continue;
    if (!VISION_PATTERNS.some((re) => re.test(row.model_id))) continue;
    candidates.push({ credentialId: row.credential_id, model: row.model_id, provider });
  }
  candidates.sort(
    (a, b) => PROVIDER_ORDER.indexOf(a.provider) - PROVIDER_ORDER.indexOf(b.provider),
  );
  return candidates[0] ?? null;
}

/** Runs the vision pass and stores it. Returns null when it can't run. */
export async function runVisionAnalysis(
  db: DB,
  videoId: string,
): Promise<{ model: string; vision: VisionAnalysis } | null> {
  const video = await loadReferenceVideo(db, videoId);
  if (!video) throw new AnalyzerError("That reference video no longer exists.", "not_found");
  const keyframes = parseKeyframes(video.keyframes as Json | null);
  if (keyframes.length === 0) return null;

  const choice = await pickVisionModel(db, video.workspaceId);
  if (!choice) return null;
  const adapter = getAdapter(choice.provider);
  if (!adapter?.chat) return null;

  const connection = await unlockConnection(db, choice.credentialId, {});

  // Download a bounded number of frames (small JPEGs) as base64.
  const parts: ChatContentPart[] = [
    {
      type: "text",
      text: `Duration ${Math.round(video.probe?.durationSeconds ?? 0)}s, ${video.width ?? 0}x${video.height ?? 0}, ${Math.round(video.probe?.fps ?? 0)} fps. Analyze these ${keyframes.length} frames in order.`,
    },
  ];
  const frames: { at: number; base64: string }[] = [];
  for (const frame of keyframes.slice(0, 8)) {
    const { data: blob, error } = await db.storage.from(REFERENCES_BUCKET).download(frame.path);
    if (error || !blob) continue;
    const bytes = Buffer.from(await blob.arrayBuffer());
    if (bytes.length > 1_500_000) continue;
    frames.push({ at: frame.at, base64: bytes.toString("base64") });
  }
  if (frames.length === 0) return null;
  for (const frame of frames) {
    parts.push({ type: "text", text: `Frame at ${frame.at.toFixed(2)}s:` });
    parts.push({ type: "image", mimeType: "image/jpeg", base64: frame.base64 });
  }

  const result = await adapter.chat(
    { apiKey: connection.apiKey, baseUrl: connection.baseUrl, timeoutMs: 120_000 },
    {
      model: choice.model,
      system: SYSTEM,
      messages: [{ role: "user", content: parts }],
      temperature: 0.2,
      maxTokens: 2500,
      json: true,
    },
  );

  const parsed = visionAnalysisSchema.safeParse(extractJson(result.text));
  if (!parsed.success) {
    throw new AnalyzerError("The vision model returned an unexpected format.", "unknown");
  }

  const { error } = await db
    .from("reference_videos")
    .update({
      vision: parsed.data as unknown as Json,
      vision_model: result.model.slice(0, 200),
    })
    .eq("id", videoId);
  if (error) throw new AnalyzerError("Could not save the vision analysis.", "unknown");
  return { model: result.model, vision: parsed.data };
}
