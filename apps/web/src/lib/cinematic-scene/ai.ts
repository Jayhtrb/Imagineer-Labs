import "server-only";

import { extractJson } from "@imagineer/director";
import type { UsageRecord } from "@imagineer/production";
import { z } from "zod";
import { selectVisionModel } from "@/lib/production/vision";
import { completeChat, completeStructured, type ChatUsage } from "@/lib/production/llm";
import type { DB } from "@/lib/video/service";
import {
  CINEMATIC_CAMERA_PRESETS,
  CINEMATIC_LIMITS,
  CINEMATIC_MOODS,
  CINEMATIC_TEMPLATES,
  CINEMATIC_QUALITY_PRESETS,
  cinematicKeyframeSchema,
  cinematicSceneSpecSchema,
  getCinematicTemplate,
  normalizeShotTiming,
  type CinematicCameraPresetId,
  type CinematicOrientation,
  type CinematicQuality,
  type CinematicSceneSpec,
  type CinematicTemplateId,
} from "./types";

/**
 * Reference-image interpretation and structured scene planning through the
 * existing API Hub. No provider SDKs or paid subscriptions are introduced here:
 * vision uses the same healthy image-capable chat model selection as the
 * production QA critique, and scene planning uses the existing structured
 * completion path. The result is a validated CinematicSceneSpec — never raw,
 * unvalidated generated code.
 */

export class CinematicAiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CinematicAiError";
  }
}

export const referenceAnalysisSchema = z.object({
  environment: z.string().trim().min(1).max(900),
  subject: z.string().trim().min(1).max(600),
  objects: z.array(z.string().trim().min(1).max(200)).max(24).default([]),
  lighting: z.string().trim().min(1).max(600),
  palette: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
  composition: z.string().trim().min(1).max(600),
  camera: z.string().trim().max(500).default(""),
  mood: z.string().trim().max(400).default(""),
  suggestedTemplate: z.enum(["cloud-sea", "golden-plains", "neon-horizon", "aurora-peaks"]),
  titleIdeas: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  notes: z.array(z.string().trim().min(1).max(400)).max(10).default([]),
});
export type ReferenceAnalysis = z.infer<typeof referenceAnalysisSchema>;

export interface ReferenceAnalysisResult {
  analysis: ReferenceAnalysis;
  provider: string;
  model: string;
  usage: ChatUsage;
}

const REFERENCE_SYSTEM = [
  "You are a cinematographer and visual development artist. You receive one reference image (a film still, concept painting, photo or AI image) and the user's scene idea. Analyse what is actually visible; never invent objects, text or lighting that are not in the image.",
  "Describe it so a director can rebuild the same feeling as a real-time 3D cinematic scene: environment, subject, key objects, lighting, palette, composition, camera/lens feel and mood, then choose the closest reusable Imagineer template.",
  "Template choices:",
  ...CINEMATIC_TEMPLATES.map(
    (template) => `- ${template.id} (${template.name}): ${template.bestFor}`,
  ),
  "Reply with one strict JSON object and nothing else, using exactly this shape:",
  '{"environment":"...","subject":"...","objects":["..."],"lighting":"...","palette":["#rrggbb or colour name"],"composition":"...","camera":"...","mood":"...","suggestedTemplate":"cloud-sea|golden-plains|neon-horizon|aurora-peaks","titleIdeas":["..."],"notes":["..."]}',
  "Keep every field concise, concrete and grounded in the image. titleIdeas should be short cinematic titles (max 6 words).",
].join("\n");

export async function analyzeReferenceImage(
  db: DB,
  workspaceId: string,
  input: {
    base64: string;
    mimeType: string;
    prompt: string;
    preferredModel?: { provider?: string | null; model?: string | null } | null;
  },
): Promise<ReferenceAnalysisResult> {
  const selection = await selectVisionModel(db, workspaceId, input.preferredModel ?? null);
  if (!selection.ok) throw new CinematicAiError(selection.reason);
  const base64 = input.base64.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (!base64 || base64.length > 14_000_000) {
    throw new CinematicAiError(
      "The reference image is too large to analyse. Use an image under about 6 MB.",
    );
  }
  const mimeType = /^image\/(png|jpeg|webp)$/i.test(input.mimeType)
    ? input.mimeType.toLowerCase()
    : "image/png";
  const promptText = [
    "TASK: Interpret this reference image for a cinematic 3D scene.",
    `User's scene idea: ${input.prompt.trim().slice(0, 1200) || "(no written idea supplied — derive it from the image)"}`,
    "Analyse the image and return the required JSON object only.",
  ].join("\n");
  let completion: Awaited<ReturnType<typeof completeChat>>;
  try {
    completion = await completeChat(db, workspaceId, {
      task: "cinematic.reference",
      system: REFERENCE_SYSTEM,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: promptText },
            { type: "image", mimeType, base64 },
          ],
        },
      ],
      temperature: 0.25,
      maxTokens: 1800,
      preferredModel: selection.choice,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The vision model request failed.";
    throw new CinematicAiError(`Reference-image analysis failed: ${message}`);
  }
  let parsed: z.ZodSafeParseResult<ReferenceAnalysis>;
  try {
    parsed = referenceAnalysisSchema.safeParse(extractJson(completion.text));
  } catch {
    throw new CinematicAiError(
      "The vision model returned an unreadable reference analysis. Try again or use a clearer reference image.",
    );
  }
  if (!parsed.success) {
    throw new CinematicAiError(
      `The vision model returned an incomplete reference analysis (${parsed.error.issues[0]?.message ?? "invalid shape"}). Try again.`,
    );
  }
  return {
    analysis: parsed.data,
    provider: completion.usage.provider,
    model: completion.usage.model,
    usage: completion.usage,
  };
}

const aiLookSchema = z
  .object({
    mood: z.enum(CINEMATIC_MOODS).optional(),
    accentColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    exposure: z.number().min(0.6).max(1.6).optional(),
    contrast: z.number().min(0.7).max(1.4).optional(),
    saturation: z.number().min(0.5).max(1.6).optional(),
    haze: z.number().min(0).max(1).optional(),
    cloudCoverage: z.number().min(0).max(1).optional(),
    godRays: z.number().min(0).max(1).optional(),
    bloom: z.number().min(0).max(1).optional(),
    grain: z.number().min(0).max(1).optional(),
    vignette: z.number().min(0).max(1).optional(),
    stars: z.number().min(0).max(1).optional(),
    particles: z.number().min(0).max(1).optional(),
  })
  .partial();

const aiShotSchema = z.object({
  durationSeconds: z
    .number()
    .min(CINEMATIC_LIMITS.minShotSeconds)
    .max(CINEMATIC_LIMITS.maxShotSeconds),
  cameraPreset: z.enum(
    CINEMATIC_CAMERA_PRESETS.map((preset) => preset.id) as [
      CinematicCameraPresetId,
      ...CinematicCameraPresetId[],
    ],
  ),
  cameraIntensity: z.number().min(0.4).max(1.6).optional(),
  fov: z.number().min(24).max(65).optional(),
  transition: z.enum(["fade", "cut"]).optional(),
  keyframes: z.array(cinematicKeyframeSchema).min(2).max(5).optional(),
});

const aiSceneSpecSchema = z.object({
  title: z.string().trim().min(1).max(120),
  subtitle: z.string().trim().max(200).optional().default(""),
  kicker: z.string().trim().max(60).optional().default("A CINEMATIC SCENE"),
  template: z.enum(["cloud-sea", "golden-plains", "neon-horizon", "aurora-peaks"]),
  shots: z.array(aiShotSchema).min(1).max(8),
  look: aiLookSchema.optional().default({}),
});

export interface CinematicPlanRequest {
  /** The scene idea / description. May be empty when a reference image is provided. */
  prompt: string;
  reference?: ReferenceAnalysis | null;
  /** "auto" lets the model choose; otherwise the user's template choice wins. */
  templateChoice: "auto" | CinematicTemplateId;
  orientation: CinematicOrientation;
  quality: CinematicQuality;
  durationSeconds: number;
  shotCount: number;
  /** Optional project name hint. */
  name?: string;
}

export interface CinematicPlanResult {
  spec: CinematicSceneSpec;
  usage: ChatUsage;
  templateSelectedByAI: boolean;
  requestedTemplate: "auto" | CinematicTemplateId;
}

const TEMPLATE_HINT = CINEMATIC_TEMPLATES.map(
  (template) =>
    `- ${template.id} (${template.name}): ${template.description} Best for: ${template.bestFor}. Default mood: ${template.mood}; default accent: ${template.accentColor}.`,
).join("\n");

const CINEMATIC_SKILL_NAME = "Cinematic Scene Studio Direction";

const FALLBACK_DIRECTION_GUIDANCE =
  "Design a short, wordless filmic moment rendered by the deterministic Three.js cinematic engine. Pick the reusable world that honours the reference/idea. Shot 1 establishes with a slower move; every later shot must change shot size and movement. Use fade-through-black at the start and end; hard cuts only for deliberate rhythm. Keep the subject readable, use haze/god rays for depth and keep grain modest. Write one short evocative title, one optional subtitle line and a quiet overline.";

/**
 * Reads the adapted cinematic-direction guidance from the existing Skills
 * Registry (built-in seed `Cinematic Scene Studio Direction`, see migration
 * 20261227000000_cinematic_scene_skill.sql). Falls back to the same core
 * guidance if the seed has not been applied yet, so scene planning never
 * depends on a migration being present.
 */
async function loadCinematicSkillGuidance(db: DB, workspaceId: string): Promise<string> {
  try {
    const { data } = await db
      .from("skills")
      .select("name, content, source")
      .or(`workspace_id.is.null,workspace_id.eq.${workspaceId}`)
      .eq("name", CINEMATIC_SKILL_NAME)
      .order("source", { ascending: true })
      .limit(1)
      .maybeSingle();
    const content =
      data?.content && typeof data.content === "object"
        ? (data.content as Record<string, unknown>)
        : null;
    if (content && typeof content.guidance === "string" && content.guidance.trim().length > 0) {
      return content.guidance.trim().slice(0, 5000);
    }
  } catch {
    // Registry unavailable in an isolated/offline environment: use fallback.
  }
  return FALLBACK_DIRECTION_GUIDANCE;
}

function plannerSystem(
  templateChoice: "auto" | CinematicTemplateId,
  skillGuidance: string,
): string {
  const forced = templateChoice !== "auto" ? getCinematicTemplate(templateChoice) : null;
  return [
    "You are the cinematic director for Imagineer Labs' Cinematic Scene Studio. You design short filmic 3D scenes that a deterministic Three.js template runtime will render. You are NOT writing code; you output one strict JSON scene specification.",
    "",
    'APPLY THIS GUIDANCE FROM THE SKILLS REGISTRY — "Cinematic Scene Studio Direction" (adapted from the MIT-licensed threejs-cinematic-skill-for-agents, translated into structured planning; follow it):',
    skillGuidance,
    "",
    "Available templates (reusable 3D worlds):",
    TEMPLATE_HINT,
    "Camera presets (validated movements):",
    ...CINEMATIC_CAMERA_PRESETS.map((preset) => `- ${preset.id}: ${preset.description}`),
    "Moods: signature (template's own look), dawn, golden, dusk, night, storm. Look controls are numeric 0–1: haze, cloudCoverage, godRays, bloom, grain, vignette, stars, particles; exposure 0.6–1.6, contrast 0.7–1.4, saturation 0.5–1.6. Use the template's own mood/accent as defaults unless the brief calls for a different atmosphere.",
    forced
      ? `The user explicitly selected the "${forced.id}" template (${forced.name}). Use exactly that template.`
      : "Choose the template that best fits the scene idea/reference. Prefer a strong visual match over variety.",
    "Shot rules:",
    "- The user's requested shot count and total duration are mandatory. Output exactly the requested number of shots; their integer-second durations must sum exactly to the requested total duration. Each shot is 2–10 seconds.",
    '- Every shot has: durationSeconds (integer), cameraPreset (one of the ids above), optional cameraIntensity 0.4–1.6 (default 1), optional fov 24–65, optional transition "fade" or "cut" (transition INTO that shot; use fade at the start and end of the film; use cut only for a deliberate hard cut).',
    "- Shot 1 should establish the world with a slower move (push-in, crane-up, orbit, drone-forward); vary shot sizes and movements between shots so a cut is felt. Never repeat the same camera size/preset back-to-back unless it is a deliberate match cut.",
    "- Optional keyframes may replace a preset for precision: an array of 2–5 objects {at: 0–1, position:[x,y,z], lookAt:[x,y,z], fov?}, ordered from at:0 to at:1, within position x ±120, y −20..160, z ±180 and lookAt x ±120, y −40..160, z ±180. Use keyframes sparingly; presets are preferred for reliability.",
    '- Title: evocative, short (≤ 80 chars, 2–7 words), specific to the idea. Subtitle: one cinematic line (≤ 140 chars). Kicker: a short overline (≤ 40 chars), default "A CINEMATIC SCENE".',
    "- Keep text free of quotes/markdown. No text embedded in the 3D world beyond this title overlay.",
    "Look rules: choose values that create a cinematic, restrained image and fit the template. Typical: haze 0.35–0.65, cloudCoverage 0.45–0.75, godRays 0.45–0.8, bloom 0.4–0.7, grain 0.25–0.45, vignette 0.35–0.55, stars 0.5–0.85, particles 0.35–0.7. Avoid crushing everything to black; keep the subject readable.",
    "If a reference analysis is supplied, ground the title, palette, mood, camera and environment in it. Do not contradict the chosen template's world; choose the template whose world can honour the reference.",
    "Reply with one strict JSON object and nothing else (no markdown fences, no commentary), using exactly this shape:",
    '{"title":"...","subtitle":"...","kicker":"A CINEMATIC SCENE","template":"cloud-sea|golden-plains|neon-horizon|aurora-peaks","shots":[{"durationSeconds":4,"cameraPreset":"push-in","cameraIntensity":1,"transition":"fade"}],"look":{"mood":"signature","accentColor":"#ffb27a","exposure":1,"contrast":1.05,"saturation":1.05,"haze":0.45,"cloudCoverage":0.55,"godRays":0.6,"bloom":0.55,"grain":0.32,"vignette":0.45,"stars":0.6,"particles":0.5}}',
    "Every required field and key must be present. Do not add extra top-level keys.",
  ].join("\n");
}

export async function generateCinematicScenePlan(
  db: DB,
  workspaceId: string,
  request: CinematicPlanRequest,
): Promise<CinematicPlanResult> {
  const duration = Math.max(
    CINEMATIC_LIMITS.minDurationSeconds,
    Math.min(CINEMATIC_LIMITS.maxDurationSeconds, Math.round(request.durationSeconds)),
  );
  const shotCount = Math.max(
    CINEMATIC_LIMITS.minShots,
    Math.min(CINEMATIC_LIMITS.maxShots, Math.round(request.shotCount)),
  );
  const templateChoice = request.templateChoice === "auto" ? "auto" : request.templateChoice;
  const selectedTemplate = templateChoice !== "auto" ? getCinematicTemplate(templateChoice) : null;
  const qualityLabel = CINEMATIC_QUALITY_PRESETS[request.quality]?.label ?? request.quality;
  const lines: string[] = [
    "TASK: Design a short cinematic scene specification for the Imagineer Cinematic Scene Studio.",
    "",
    "REQUEST",
    `Scene idea: ${request.prompt.trim().slice(0, 1800) || "(no written idea — derive from the reference analysis)"}`,
    `User's project name hint: ${request.name?.trim().slice(0, 120) || "(none)"}`,
    `Orientation: ${request.orientation === "portrait" ? "portrait 9:16" : "landscape 16:9"}`,
    `Preferred render quality: ${qualityLabel}`,
    `Total duration: exactly ${duration} seconds`,
    `Number of shots: exactly ${shotCount}`,
    `Template selection: ${selectedTemplate ? `use "${selectedTemplate.id}" (${selectedTemplate.name})` : "choose the best template"}`,
    "",
  ];
  if (request.reference) {
    lines.push("REFERENCE IMAGE ANALYSIS (from the existing API Hub vision model)");
    lines.push(JSON.stringify(request.reference, null, 2).slice(0, 6000));
    lines.push("");
  }
  lines.push(
    "Return the JSON object only.",
    "Remember: exactly " +
      shotCount +
      " shot(s), durations summing to exactly " +
      duration +
      " seconds, each shot 2–10 seconds.",
  );
  const prompt = lines.join("\n");
  const skillGuidance = await loadCinematicSkillGuidance(db, workspaceId);

  let completion: { value: z.infer<typeof aiSceneSpecSchema>; usage: ChatUsage };
  try {
    completion = await completeStructured(db, workspaceId, {
      task: "cinematic.plan",
      system: plannerSystem(templateChoice, skillGuidance),
      prompt,
      schema: aiSceneSpecSchema,
      temperature: 0.55,
      maxTokens: 3600,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The scene planner request failed.";
    throw new CinematicAiError(`Scene planning failed: ${message}`);
  }

  const raw = completion.value;
  const template = selectedTemplate ? selectedTemplate.id : raw.template;
  const templateInfo = getCinematicTemplate(template) ?? CINEMATIC_TEMPLATES[0]!;
  const shots = normalizeShotTiming({
    shots: raw.shots.map((shot) => ({
      durationSeconds: shot.durationSeconds,
      cameraPreset: shot.cameraPreset,
      cameraIntensity: shot.cameraIntensity ?? 1,
      ...(shot.fov != null ? { fov: shot.fov } : {}),
      transition: shot.transition ?? "fade",
      ...(shot.keyframes ? { keyframes: shot.keyframes } : {}),
    })),
    shotCount,
    durationSeconds: duration,
  });
  const lookInput = raw.look ?? {};
  const look = {
    mood: lookInput.mood ?? templateInfo.mood,
    accentColor: (lookInput.accentColor ?? templateInfo.accentColor).toUpperCase(),
    exposure: lookInput.exposure ?? 1,
    contrast: lookInput.contrast ?? 1.05,
    saturation: lookInput.saturation ?? 1.05,
    haze: lookInput.haze ?? 0.45,
    cloudCoverage: lookInput.cloudCoverage ?? 0.55,
    godRays: lookInput.godRays ?? 0.6,
    bloom: lookInput.bloom ?? 0.55,
    grain: lookInput.grain ?? 0.32,
    vignette: lookInput.vignette ?? 0.45,
    stars: lookInput.stars ?? (templateInfo.mood === "night" ? 0.8 : 0.35),
    particles: lookInput.particles ?? 0.5,
  };
  const title =
    (raw.title || templateInfo.defaultTitle).trim().slice(0, 80) || templateInfo.defaultTitle;
  const subtitle = (raw.subtitle ?? "").trim().slice(0, 140);
  const kicker = (raw.kicker || "A CINEMATIC SCENE").trim().slice(0, 40);
  const parsed = cinematicSceneSpecSchema.safeParse({
    schemaVersion: 1,
    title,
    subtitle,
    kicker,
    template,
    orientation: request.orientation,
    quality: request.quality,
    shots,
    look,
  });
  if (!parsed.success) {
    throw new CinematicAiError(
      `The scene plan did not validate (${parsed.error.issues[0]?.message ?? "invalid shape"}). Try again.`,
    );
  }
  return {
    spec: parsed.data,
    usage: completion.usage,
    templateSelectedByAI: templateChoice === "auto",
    requestedTemplate: templateChoice,
  };
}

/** Aggregate helper used by the studio service for the saved generation summary. */
export interface CinematicGenerationSummary {
  provider: string;
  model: string;
  llmLabel: string;
  attempts: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  referenceAnalysis?: {
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    costUsd: number | null;
  };
}

export function summarizeGeneration(
  plan: CinematicPlanResult,
  analysis?: ReferenceAnalysisResult | null,
): CinematicGenerationSummary {
  const usageRecords: UsageRecord[] = [
    ...(analysis ? analysis.usage.usage : []),
    ...plan.usage.usage,
  ];
  const costs = usageRecords.map((record) => record.costUsd);
  const allPriced = costs.every((cost): cost is number => typeof cost === "number");
  return {
    provider: plan.usage.provider,
    model: plan.usage.model,
    llmLabel: plan.usage.llmLabel,
    attempts: plan.usage.attempts + (analysis ? analysis.usage.attempts : 0),
    inputTokens: plan.usage.inputTokens + (analysis ? analysis.usage.inputTokens : 0),
    outputTokens: plan.usage.outputTokens + (analysis ? analysis.usage.outputTokens : 0),
    costUsd: allPriced ? costs.reduce((sum, cost) => sum + cost, 0) : null,
    ...(analysis
      ? {
          referenceAnalysis: {
            provider: analysis.provider,
            model: analysis.model,
            inputTokens: analysis.usage.inputTokens,
            outputTokens: analysis.usage.outputTokens,
            costUsd: analysis.usage.costUsd,
          },
        }
      : {}),
  };
}
