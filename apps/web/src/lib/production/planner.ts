import "server-only";

import {
  CapabilityError,
  CapabilityRegistry,
  SCENE_ENGINE_IDS,
  SCENE_ENGINE_LABELS,
  isSceneEngineId,
  productionPlanSchema,
  productionBriefSchema,
  sceneDurationSeconds,
  storyboardSchema,
  type CapabilityAvailability,
  type CapabilityDescriptor,
  type ChannelProfileRecord,
  type ProductionBrief,
  type ProductionModelFallback,
  type ProductionPlan,
  type SceneEngineId,
  type StagePlan,
  type StageType,
  type Storyboard,
  type StoryboardScene,
} from "@imagineer/production";
import { PLATFORM_PRESETS } from "@imagineer/director";
import { z } from "zod";
import type { DB } from "@/lib/video/service";
import { completeStructured } from "./llm";
import { resolveDurationPolicy } from "./duration-policy";
import {
  allocateSceneDurations,
  countSpokenWords,
  estimateNarrationSeconds,
  transitionOverlapsSeconds,
  wordBudgets,
  type TimingOptions,
} from "./timing";

/** What the AI Director must return (validated + repaired once on mismatch). */
const sceneDirectionSchema = z.object({
  narrativePurpose: z.string().trim().max(600).default(""),
  visualApproach: z.string().trim().max(1000).default(""),
  motionNotes: z.string().trim().max(600).default(""),
  compositionNotes: z.string().trim().max(600).default(""),
  transitionOut: z.string().trim().max(160).default(""),
  pacing: z.string().trim().max(240).default(""),
  narrationRelationship: z.string().trim().max(600).default(""),
});

const directorSceneSchema = z.object({
  title: z.string().trim().min(1).max(140),
  purpose: z.string().trim().max(300).default(""),
  narration: z.string().trim().min(1).max(1200),
  onScreenText: z.string().trim().max(160).default(""),
  visualDirection: z.string().trim().max(600).default(""),
  cameraInstruction: z.string().trim().max(200).default(""),
  durationSeconds: z.number().min(2).max(45),
  transitionIn: z.enum(["cut", "fade", "slide", "wipe", "zoom"]).default("fade"),
  requiredCapabilities: z.array(z.string().trim().min(1).max(80)).max(8).default([]),
  /** Wave 1.3 per-scene production technique chosen by the Director. */
  technique: z.string().trim().max(80).optional(),
  studioKind: z.string().trim().max(40).optional(),
  huashuGrammar: z.string().trim().max(40).optional(),
  direction: sceneDirectionSchema.optional(),
  diagram: z
    .object({
      title: z.string().trim().max(120).default(""),
      steps: z
        .array(
          z.object({
            label: z.string().trim().min(1).max(80),
            detail: z.string().trim().max(160).default(""),
          }),
        )
        .min(2)
        .max(6),
    })
    .optional(),
});

const directorOutputSchema = z.object({
  title: z.string().trim().min(3).max(140),
  summary: z.string().trim().max(600).default(""),
  scenes: z.array(directorSceneSchema).min(2).max(12),
  /** Optional stage hints; unknown/required-stage names are tolerated and ignored. */
  stages: z.array(z.string().trim().min(1).max(60)).max(16).default([]),
  /** Wave 1 browser scene engine chosen by the Director when scene_production runs. */
  sceneEngine: z.string().trim().max(80).optional(),
  notes: z.array(z.string().max(400)).max(8).default([]),
});
type DirectorOutput = z.infer<typeof directorOutputSchema>;

const timingRevisionSchema = z.object({
  narrations: z.array(z.string().trim().min(1).max(1200)).min(2).max(12),
  notes: z.array(z.string().max(300)).max(6).default([]),
});

const STUDIO_KINDS = [
  "stick-figure",
  "kinetic-typography",
  "infographic",
  "whiteboard",
  "two-d-character",
  "svg-canvas",
  "three-scene",
  "cinematic",
] as const;

const HUASHU_GRAMMARS = ["y5_kinetic_type", "y3_whiteboard", "t1_3b1b", "t3_finance_chart"] as const;

function normalizeTechnique(raw: string | undefined | null): string | null {
  const value = raw?.trim();
  if (!value) return null;
  if (isSceneEngineId(value)) return value;
  if (["image.generate", "image", "still", "image_still"].includes(value)) return "image.generate";
  if (["motion.2d", "diagram.builder", "native", "motion", "diagram", "motion.2d.diagram"].includes(value)) {
    return "motion.2d";
  }
  return null;
}


function minCompositionSecondsForNarration(
  narrations: string[],
  transitions: Array<string | undefined>,
  options: TimingOptions,
): { estimationSeconds: number; minimumCompositionSeconds: number; capacities: number[] } {
  const estimates = narrations.map((text) => estimateNarrationSeconds(text, {
    wordsPerSecond: options.wordsPerSecond,
    sentencePauseSeconds: options.sentencePauseSeconds,
    clausePauseSeconds: options.clausePauseSeconds,
  }));
  const leadPad = (options.leadInSeconds ?? 0.25) + (options.scenePaddingSeconds ?? 0.5);
  const overlaps = transitionOverlapsSeconds(
    narrations.map((_, index) => ({ narration: narrations[index]!, transitionIn: transitions[index] })),
    options.fps ?? 30,
  );
  const estimationSeconds = estimates.reduce((sum, value) => sum + value, 0);
  return {
    estimationSeconds,
    minimumCompositionSeconds: estimationSeconds + leadPad * narrations.length - overlaps,
    capacities: estimates.map((value) => Math.max(0.5, value + leadPad)),
  };
}

/** Mirrors runtime scene-engine allocation (reserve the last scene for images). */
function allocateBlueprintSceneTechniques(
  blueprint: BlueprintPlanContext,
  sceneCount: number,
  assetsSelected: boolean,
): { techniques: string[]; imageSceneIndexes: number[] } {
  const techniques: string[] = Array.from({ length: sceneCount }, () => "motion.2d");
  const engineStages = blueprint.stagePlan.filter((stage) => stage.type === "scene_production");
  const engineCount = engineStages.length;
  const reserve =
    assetsSelected && sceneCount >= engineCount + 1 && engineCount > 0 ? 1 : 0;
  const browserSceneCount = Math.max(0, sceneCount - reserve);
  let cursor = 0;
  engineStages.forEach((stage, stageIndex) => {
    const count =
      Math.floor(browserSceneCount / Math.max(1, engineCount)) +
      (stageIndex < browserSceneCount % Math.max(1, engineCount) ? 1 : 0);
    for (let offset = 0; offset < count; offset += 1) {
      const index = cursor + offset;
      if (index < sceneCount && stage.capability) techniques[index] = stage.capability;
    }
    cursor += count;
  });
  const imageSceneIndexes: number[] = [];
  for (let index = 0; index < sceneCount; index += 1) {
    if (techniques[index] === "motion.2d") {
      if (assetsSelected) {
        techniques[index] = "image.generate";
        imageSceneIndexes.push(index);
      }
    }
  }
  return { techniques, imageSceneIndexes };
}

/** How each stage runs. Capability ids are registered in the runtime registry. */
const STAGE_META: Record<StageType, { capability: string; title: string; optional: boolean }> = {
  creative_brief: { capability: "brief.compile", title: "Creative brief", optional: false },
  research: { capability: "research.web", title: "Research", optional: true },
  script: { capability: "script.compile", title: "Script", optional: false },
  storyboard: { capability: "storyboard.compile", title: "Storyboard", optional: false },
  assets: { capability: "image.generate", title: "Scene images", optional: true },
  scene_production: { capability: "video.generate", title: "Scene production", optional: true },
  narration: { capability: "audio.narration", title: "Narration", optional: true },
  editing: { capability: "composition.assemble", title: "Editing", optional: false },
  render: { capability: "video.render", title: "Rendering", optional: false },
  quality_check: { capability: "qa.verify", title: "Quality checks", optional: false },
  delivery: { capability: "delivery.package", title: "Delivery package", optional: false },
};



const DIMENSIONS: Record<string, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

function formatFor(brief: ProductionBrief) {
  const dimensions = DIMENSIONS[brief.aspectRatio] ?? DIMENSIONS["16:9"]!;
  const fps = PLATFORM_PRESETS[brief.platform]?.fps ?? 30;
  return {
    platform: brief.platform,
    aspectRatio: brief.aspectRatio,
    width: dimensions.width,
    height: dimensions.height,
    fps,
    durationSeconds: brief.durationSeconds,
  };
}

interface TechniqueStageGroup {
  engine: SceneEngineId;
  sceneIndexes: number[];
  studioKindByScene?: Record<string, string>;
  huashuGrammarByScene?: Record<string, string>;
}

function buildStagesFromTechniques(input: {
  brief: ProductionBrief;
  groups: TechniqueStageGroup[];
  imageSceneIndexes: number[];
  includeResearch: boolean;
  includeNarration: boolean;
  includeAssets: boolean;
  fps: number;
}): StagePlan[] {
  const { groups, imageSceneIndexes, includeResearch, includeNarration, includeAssets } = input;
  const hasAssets = includeAssets && imageSceneIndexes.length > 0;
  const hasNarration = includeNarration;
  const stages: StagePlan[] = [];
  const add = (stage: StagePlan) => stages.push(stage);
  const baseDeps = ["creative_brief"];
  add({
    key: "creative_brief",
    type: "creative_brief",
    title: STAGE_META.creative_brief.title,
    capability: "brief.compile",
    dependsOn: [],
    required: true,
    maxAttempts: 2,
    input: {},
  });
  if (includeResearch) {
    add({
      key: "research",
      type: "research",
      title: STAGE_META.research.title,
      capability: "research.web",
      dependsOn: [...baseDeps],
      required: false,
      condition: { capability: "research.web" },
      maxAttempts: 2,
      input: {},
    });
  }
  add({
    key: "script",
    type: "script",
    title: STAGE_META.script.title,
    capability: "script.compile",
    dependsOn: ["creative_brief", ...(includeResearch ? (["research"] as StageType[]) : [])],
    required: true,
    maxAttempts: 2,
    input: {},
  });
  add({
    key: "storyboard",
    type: "storyboard",
    title: STAGE_META.storyboard.title,
    capability: "storyboard.compile",
    dependsOn: ["script"],
    required: true,
    maxAttempts: 2,
    input: {},
  });
  add({
    key: "editing",
    type: "editing",
    title: STAGE_META.editing.title,
    capability: "composition.assemble",
    dependsOn: ["storyboard"],
    required: true,
    maxAttempts: 2,
    input: {},
  });
  if (hasAssets) {
    add({
      key: "assets",
      type: "assets",
      title: STAGE_META.assets.title,
      capability: "image.generate",
      dependsOn: ["editing"],
      required: true,
      maxAttempts: 2,
      input: { sceneIndexes: imageSceneIndexes },
    });
  }
  if (hasNarration) {
    add({
      key: "narration",
      type: "narration",
      title: STAGE_META.narration.title,
      capability: "audio.narration",
      dependsOn: ["editing"],
      required: false,
      condition: { capability: "audio.narration" },
      maxAttempts: 2,
      input: {},
    });
  }
  const sceneKeys: string[] = [];
  groups.forEach((group, index) => {
    const key = index === 0 ? "scene_production" : `scene_production_${index + 1}`;
    sceneKeys.push(key);
    const inputs: Record<string, unknown> = {
      engine: group.engine,
      mode: "scene_clips",
      sceneIndexes: group.sceneIndexes,
      engineIndex: 0,
      engineCount: 1,
      reserveSceneForImages: false,
    };
    if (group.studioKindByScene && Object.keys(group.studioKindByScene).length > 0) {
      inputs.sceneStudioKinds = group.studioKindByScene;
    }
    if (group.huashuGrammarByScene && Object.keys(group.huashuGrammarByScene).length > 0) {
      inputs.sceneGrammars = group.huashuGrammarByScene;
    }
    add({
      key,
      type: "scene_production",
      title: SCENE_ENGINE_LABELS[group.engine],
      capability: group.engine,
      dependsOn: [
        "editing",
        ...(hasAssets ? (["assets"] as StageType[]) : []),
        ...(hasNarration ? (["narration"] as StageType[]) : []),
      ],
      required: true,
      condition: { capability: group.engine },
      maxAttempts: 2,
      input: inputs,
    });
  });
  add({
    key: "render",
    type: "render",
    title: STAGE_META.render.title,
    capability: "video.render",
    dependsOn: [
      "editing",
      ...(hasAssets ? (["assets"] as StageType[]) : []),
      ...(hasNarration ? (["narration"] as StageType[]) : []),
      ...sceneKeys,
    ],
    required: true,
    maxAttempts: 2,
    input: {},
  });
  add({
    key: "quality_check",
    type: "quality_check",
    title: STAGE_META.quality_check.title,
    capability: "qa.verify",
    dependsOn: ["render"],
    required: true,
    maxAttempts: 2,
    input: {},
  });
  add({
    key: "delivery",
    type: "delivery",
    title: STAGE_META.delivery.title,
    capability: "delivery.package",
    dependsOn: ["quality_check"],
    required: true,
    maxAttempts: 2,
    input: {},
  });
  return stages;
}

function catalogText(
  capabilities: ReadonlyArray<CapabilityDescriptor & { availability: CapabilityAvailability }>,
): string {
  return capabilities
    .map((capability) => {
      const availability = capability.availability.available
        ? `AVAILABLE${capability.availability.providers.length ? ` (providers: ${capability.availability.providers.join(", ")})` : " (local engine)"}`
        : `UNAVAILABLE (${capability.availability.reason ?? "no provider connected"})`;
      return `- ${capability.id} [${capability.kind}] — ${availability}`;
    })
    .join("\n");
}

function profileText(profile: ChannelProfileRecord | null): string {
  if (!profile)
    return "No channel profile selected. Use a clear, broadly accessible educational style.";
  const c = profile.content;
  return [
    `Channel: ${profile.name} (version ${profile.version})`,
    c.identity && `Identity: ${c.identity}`,
    c.audience && `Audience: ${c.audience}`,
    c.tone && `Tone: ${c.tone}`,
    `Language: ${c.language}`,
    c.visualStyle.palette.length && `Palette: ${c.visualStyle.palette.join(", ")}`,
    c.visualStyle.motion && `Motion: ${c.visualStyle.motion}`,
    c.visualStyle.typography && `Typography: ${c.visualStyle.typography}`,
    c.visualStyle.notes && `Visual notes: ${c.visualStyle.notes}`,
    `Narration enabled: ${c.narration.enabled ? "yes" : "no"}; pace: ${c.narration.pace}${c.narration.notes ? `; notes: ${c.narration.notes}` : ""}`,
    c.rules.length && `Production rules (must follow):\n- ${c.rules.join("\n- ")}`,
    c.recurringAssets.length &&
      `Recurring assets: ${c.recurringAssets.map((asset) => `${asset.role}${asset.label ? ` (${asset.label})` : ""}`).join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const SYSTEM_PROMPT = `You are the AI Director of Imagineer Labs, an autonomous video production platform.
You own the creative plan for one video production. You decide the scenes, the narration script, the on-screen text, the visual direction for each scene, and which optional production stages are needed.
You work in AUTOPILOT: the orchestrator executes the stages after you plan. Never claim that an unavailable capability will work. Prefer capabilities listed as AVAILABLE. Each scene's "requiredCapabilities" must only contain ids from the capability catalog.
Return ONLY one JSON object matching the requested shape, with no prose or markdown fences.`;

/** Execution context derived from a validated capability blueprint (P1). */
export interface BlueprintPlanContext {
  title: string;
  summary: string;
  stagePlan: StagePlan[];
  /** Compatible provider/model fallbacks identified by the blueprint. */
  fallbacks: ProductionModelFallback[];
  capabilityRoles: Array<{ id: string; name: string; type: string; role: string }>;
  skills: Array<{ name: string; kind: string; guidance: string }>;
  missing: Array<{ name: string; reason: string; alternatives: string[] }>;
  creativeDirection: {
    visualMode: string;
    motionProfile: string;
    layout: string;
    narrationMode: string;
    styleNotes: string;
  };
  planningModel: { provider: string; model: string } | null;
  imageModel: { provider: string; model: string } | null;
  voiceModel: { provider: string; model: string } | null;
}

export interface PlanProductionInput {
  db: DB;
  workspaceId: string;
  brief: ProductionBrief;
  profile: ChannelProfileRecord | null;
  capabilities: ReadonlyArray<CapabilityDescriptor & { availability: CapabilityAvailability }>;
  /** When present, the blueprint's stage plan/skills/models/direction are honored. */
  blueprint?: BlueprintPlanContext | null;
}

export interface PlanProductionResult {
  plan: ProductionPlan;
  storyboard: Storyboard;
}

/**
 * The AI Director: discovers the registered capabilities, then produces the
 * production plan and validated storyboard in one structured call. Planning
 * usage and estimated cost are recorded on the plan (and in the API Hub).
 */
export async function planProduction(input: PlanProductionInput): Promise<PlanProductionResult> {
  const { brief, profile, capabilities, blueprint } = input;
  const format = formatFor(brief);
  const availableIds = new Set(
    capabilities.filter((c) => c.availability.available).map((c) => c.id),
  );
  const availableEngines = SCENE_ENGINE_IDS.filter((id) => availableIds.has(id));
  const imageAvailable = availableIds.has("image.generate");
  const sceneProductionRequested = brief.includeSceneProduction === true && availableEngines.length > 0;
  const imagesRequested = brief.includeImages !== false && imageAvailable;
  const recommendedScenes = Math.max(2, Math.min(6, Math.round(brief.durationSeconds / 3.5)));
  const maxScenes = Math.max(2, Math.min(8, Math.floor(brief.durationSeconds / 2.5)));
  const overlapEstimate = (recommendedScenes - 1) * 0.5;
  const totalWordBudget = Math.max(
    8,
    Math.floor(
      (brief.durationSeconds + overlapEstimate - recommendedScenes * 0.75) * 2.5 * 0.9,
    ),
  );
  const blueprintEngines = blueprint
    ? blueprint.stagePlan
        .filter((stage) => stage.type === "scene_production")
        .map((stage) => stage.capability)
        .filter((id): id is string => Boolean(id))
    : [];
  const techniqueOptions = blueprint
    ? [...new Set([...blueprintEngines, ...(blueprint.stagePlan.some((stage) => stage.type === "assets") ? ["image.generate"] : []), "motion.2d"])]
    : [
        ...(sceneProductionRequested ? availableEngines : []),
        ...(imagesRequested ? ["image.generate"] : []),
        "motion.2d",
      ];
  const recommendedSceneCountText =
    recommendedScenes === maxScenes
      ? `${recommendedScenes}`
      : `${Math.max(2, recommendedScenes - 1)}–${recommendedScenes}`;

  const promptLines = [
    "Create the production plan and storyboard for this video.",
    "",
    "BRIEF",
    `Topic: ${brief.topic}`,
    brief.creativeBrief && `Creative brief: ${brief.creativeBrief}`,
    `Format: ${brief.platform}, aspect ratio ${brief.aspectRatio}, ${format.width}x${format.height} @ ${format.fps}fps, target duration ${brief.durationSeconds}s`,
    brief.audience && `Audience: ${brief.audience}`,
    brief.tone && `Tone: ${brief.tone}`,
    brief.language && `Language: ${brief.language}`,
    `Requested extras: images=${brief.includeImages ? "yes" : "no"}, narration=${brief.includeNarration ? "yes" : "no"}, web research=${brief.includeResearch ? "yes" : "no"}, AI/3D scene production=${brief.includeSceneProduction ? "yes" : "no"}`,
    "",
    "CHANNEL PROFILE",
    profileText(profile),
    "",
    "AVAILABLE CAPABILITIES (registered in the runtime)",
    catalogText(capabilities),
    "",
    "DURATION BUDGET (Wave 1.3 — non-negotiable)",
    `Target duration: ${brief.durationSeconds}s; tolerance: ±${resolveDurationPolicy({ durationSeconds: brief.durationSeconds, durationToleranceSeconds: brief.durationToleranceSeconds }).toleranceSeconds}s.`,
    `Narration is measured at ~2.5 spoken words/second. Every scene needs 0.25s lead-in + 0.5s tail padding, and each non-cut transition overlaps ~0.5s.`,
    `Use ${recommendedSceneCountText} scenes for this duration (${maxScenes} absolute maximum); each scene is at least 2s. Total spoken narration MUST be ≤ ${totalWordBudget} words (aim for ${Math.max(6, Math.round(totalWordBudget * 0.9))}–${totalWordBudget}). Shorter is better than rushed; never exceed the target duration and never rely on the tolerance as extra writing room.`,
    `Estimated scene budget guide: ~${Math.max(3, Math.round((totalWordBudget * 0.9) / recommendedScenes))} words per scene for ${recommendedScenes} scenes. Narration must fit the scene duration; do not write lines you cannot speak in the time available.`,
    "",
    "PRODUCTION STAGES",
    "Required stages (always run, in this order): creative_brief → script → storyboard → editing → render → quality_check → delivery.",
    "Optional stages: research.web, assets (image.generate), scene_production (browser scene engines), narration (audio.narration). The orchestrator adds assets/narration/scene stages automatically when your scene techniques use them; include them in `stages` for clarity. Legacy AI video/3D (video.generate) is unavailable.",
    "",
    "AVAILABLE PRODUCTION TECHNIQUES FOR SCENES",
    `- Browser scene engines available: ${availableEngines.length ? availableEngines.join(", ") : "(none)"}`,
    `- image.generate (generated stills): ${imageAvailable && (brief.includeImages !== false) ? "available" : "NOT available/requested"}`,
    "- motion.2d (native Video Core headline/motion composition; no image needed) and diagram.builder (native diagram layout when a scene has diagram steps) are always available.",
    ...(techniqueOptions.length
      ? [`- For this production, valid per-scene technique values are: ${techniqueOptions.join(", ")}.`]
      : []),
    ...(sceneProductionRequested && !blueprint
      ? [
          "- Technique selection: choose the technique that best serves each scene's narrative purpose. Do NOT default every scene to one engine or to generated stills. For 3+ scenes, use at least two distinct techniques whenever at least two are available; use image.generate for at most half the scenes unless the brief is explicitly a cinematic stills-led documentary. A single scene may be image.generate, a different scene huashu.motion/lineart.animation/papercraft.scene/hyperframes.render/browser.studio, and another native motion.2d/diagram.builder.",
          "- browser.studio: AI Browser Studio renders a self-contained browser animation; set `studioKind` to one of stick-figure, kinetic-typography, infographic, whiteboard, two-d-character, svg-canvas, three-scene, cinematic (choose by story: stick-figure for human/simple explanations, kinetic-typography for bold statements, infographic for data/processes, whiteboard for teaching, two-d-character for a presenter, svg-canvas for data-art motion, three-scene for 2.5D/3D, cinematic for documentary/cinematic camera scenes).",
          "- huashu.motion: set `huashuGrammar` to y5_kinetic_type (bold kinetic type), y3_whiteboard (hand-drawn teaching), t1_3b1b (math/diagram explainer) or t3_finance_chart only when chart data is supplied; kinetic typography/data/whiteboard scenes suit it.",
          "- papercraft.scene: pop-up paper worlds; lineart.animation: ink/line-art illustration; hyperframes.render: precise HTML/CSS/GSAP compositions; image.generate: cinematic documentary stills and photographic visual moments where a still with camera motion serves the story.",
          "- Avoid repetitive visuals, unnecessary static scenes and excessive generated stills: vary techniques, visual scale, composition and motion across scenes while keeping one coherent palette/style. Creative choices must serve the story, not demonstrate engines.",
        ]
      : []),
    ...(blueprint
      ? [
          "- This is a fixed capability-blueprint production: use only the stage plan's selected techniques; per-scene technique will be mapped to the blueprint allocation. Still write rich direction fields for every scene.",
        ]
      : []),
    "",
    "WHAT TO RETURN (JSON object only)",
    `{
  "title": "short production title",
  "summary": "one or two sentence creative summary",
  "scenes": [
    {
      "title": "short scene title",
      "purpose": "what this scene teaches or achieves",
      "narration": "exact voiceover line(s) for this scene — respect the word budget and scene duration",
      "onScreenText": "short headline shown on screen (max 9 words)",
      "visualDirection": "concrete visual direction for this scene (for image scenes: a still image with no text; for browser/native scenes: the visual composition and focal subject)",
      "cameraInstruction": "camera or motion note",
      "durationSeconds": 4,
      "transitionIn": "fade",
      "technique": "browser.studio",
      "studioKind": "stick-figure",
      "huashuGrammar": "y5_kinetic_type",
      "direction": {
        "narrativePurpose": "why this scene exists in the story arc",
        "visualApproach": "the visual storytelling idea, focal subject and style (not just the engine name)",
        "motionNotes": "what moves, how it enters/exits, easing, pacing; ensure animation visibly progresses",
        "compositionNotes": "framing, hierarchy, safe margins, readable type and color contrast",
        "transitionOut": "how this scene hands off to the next (cut/fade/slide/wipe/zoom with intent)",
        "pacing": "fast/medium/slow and why it fits the narration beat",
        "narrationRelationship": "how the visual beat is timed to the spoken line"
      },
      "requiredCapabilities": ["browser.studio"]
    }
  ],
  "stages": ["scene_production", "narration"],
  "notes": ["optional production notes"]
}`,
    "",
    "RULES",
    `- Use ${recommendedSceneCountText} scenes (maximum ${maxScenes}); scene durations must sum to the target plus transition overlap; composition duration must land within the target ± tolerance.`,
    "- Start with a hook scene that makes the topic compelling; end with a clear takeaway; every scene must advance the story.",
    `- Write narration that is accurate, engaging and fits the duration at ~2.5 words/second: total ≤ ${totalWordBudget} words. Do not exceed the word budget; the narration stage will otherwise compress or reject the script.`,
    "- onScreenText is short (<= 9 words) and does not repeat the full narration.",
    "- For image scenes, visualDirection must describe a concrete, cinematic still image; never ask for text, captions or logos in the image. For non-image scenes, describe the browser/native visual composition.",
    "- Every scene MUST include a `technique` (from the valid list), a `direction` object with all fields, and `requiredCapabilities` containing only available capability ids. Set studioKind when technique is browser.studio and huashuGrammar when technique is huashu.motion.",
    "- Keep requiredCapabilities consistent with the capability catalog; never require an UNAVAILABLE capability.",
    "- Include 'assets' in stages when any scene uses image.generate; include 'narration' when narration is requested; include 'scene_production' when any scene uses a browser scene engine.",
    "- Use a transitionIn for each scene after the first; choose transitions deliberately and avoid constant whips/zooms. Non-cut transitions overlap adjacent scenes by ~0.5s.",
    "- Respect every channel rule above.",
  ]
    .filter(Boolean)
    .join("\n");
  const blueprintPrompt = blueprint ? buildBlueprintPrompt(blueprint) : "";
  const prompt = blueprintPrompt ? `${promptLines}\n\n${blueprintPrompt}` : promptLines;

  const { value: initialValue, usage: initialUsage } = await completeStructured(input.db, input.workspaceId, {
    task: blueprint ? "production.plan.blueprint" : "production.plan",
    system: SYSTEM_PROMPT,
    prompt,
    schema: directorOutputSchema,
    temperature: 0.7,
    maxTokens: 4000,
    preferredModel: blueprint?.planningModel ?? null,
  });

  const timingTolerance = resolveDurationPolicy({
    durationSeconds: brief.durationSeconds,
    durationToleranceSeconds: brief.durationToleranceSeconds,
  }).toleranceSeconds;
  const timingOptions: TimingOptions = {
    targetSeconds: brief.durationSeconds,
    toleranceSeconds: timingTolerance,
    fps: format.fps,
  };
  const narrationExpected =
    brief.includeNarration &&
    (blueprint
      ? blueprint.stagePlan.some((stage) => stage.type === "narration")
      : availableIds.has("audio.narration"));
  let value = initialValue;
  let usage = initialUsage;
  let timingRevisions = 0;
  const timingNotes: string[] = [];

  if (narrationExpected) {
    let scenes = value.scenes.map((scene) => ({ ...scene }));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const timingInputs = scenes.map((scene) => ({
        title: scene.title,
        narration: scene.narration,
        transitionIn: scene.transitionIn,
      }));
      const budgets = wordBudgets(timingInputs, timingOptions);
      const minInfo = minCompositionSecondsForNarration(
        scenes.map((scene) => scene.narration),
        scenes.map((scene) => scene.transitionIn),
        timingOptions,
      );
      const fitsTarget =
        budgets.fitsBudget && minInfo.minimumCompositionSeconds <= brief.durationSeconds + 0.05;
      const fitsTolerance =
        minInfo.minimumCompositionSeconds <= brief.durationSeconds + timingTolerance + 0.05;
      if (fitsTarget) break;
      if (!fitsTolerance && attempt === 1) break;
      const budgetLines = scenes
        .map(
          (scene, index) =>
            `${index + 1}. "${scene.title}" — max ${budgets.perSceneWords[index] ?? Math.max(2, Math.floor(budgets.totalWords / scenes.length))} words (currently ${countSpokenWords(scene.narration)}): ${scene.narration}`,
        )
        .join("\n");
      const revisionPrompt = `The AI Director drafted a storyboard for a ${brief.durationSeconds}s video (tolerance ±${timingTolerance}s).
Estimated narration is ${minInfo.estimationSeconds.toFixed(2)}s; with 0.25s lead-in + 0.5s scene padding per scene and transition overlaps, the minimum composition is ${minInfo.minimumCompositionSeconds.toFixed(2)}s against a target of ${brief.durationSeconds}s.
Rewrite ONLY the narration lines so the story still lands in the same scene order and each line fits its spoken-word budget at ~2.5 words/second. Preserve the story, meaning, facts and on-screen text; do not add new claims, stage directions, markdown or emojis. Keep exactly ${scenes.length} narrations.
Target total: at most ${budgets.totalWords} spoken words; per-scene max words: [${budgets.perSceneWords.join(", ")}].
Scenes:
${budgetLines}

Return JSON only: {"narrations": ["short narration for scene 1", ... exactly ${scenes.length} strings ...], "notes": ["optional editor note"]}`;
      try {
        const revision = await completeStructured(input.db, input.workspaceId, {
          task: "production.timing.replan",
          system:
            "You are the AI Director's timing editor. Shorten narration to the stated word budgets without losing the story. Return only the requested JSON.",
          prompt: revisionPrompt,
          schema: timingRevisionSchema,
          temperature: 0.2,
          maxTokens: 1800,
          preferredModel: blueprint?.planningModel ?? null,
        });
        if (revision.value.narrations.length !== scenes.length) {
          timingNotes.push(
            `Timing editor returned ${revision.value.narrations.length} narrations for ${scenes.length} scenes; kept the original draft.`,
          );
          break;
        }
        scenes = scenes.map((scene, index) => ({
          ...scene,
          narration: revision.value.narrations[index] ?? scene.narration,
        }));
        usage = {
          ...usage,
          usage: [...usage.usage, ...revision.usage.usage],
          costUsd:
            usage.costUsd == null || revision.usage.costUsd == null
              ? null
              : usage.costUsd + revision.usage.costUsd,
          attempts: usage.attempts + revision.usage.attempts,
          inputTokens: usage.inputTokens + revision.usage.inputTokens,
          outputTokens: usage.outputTokens + revision.usage.outputTokens,
        };
        timingRevisions += 1;
        timingNotes.push(
          `Timing editor shortened narration (revision ${timingRevisions}): ${revision.value.notes.join(" ")}`.slice(
            0,
            480,
          ),
        );
      } catch (error) {
        timingNotes.push(
          `Timing editor unavailable: ${error instanceof Error ? error.message : "unknown error"}`.slice(0, 480),
        );
        break;
      }
    }
    value = { ...value, scenes };
  }

  const finalMin = minCompositionSecondsForNarration(
    value.scenes.map((scene) => (narrationExpected ? scene.narration : "")),
    value.scenes.map((scene) => scene.transitionIn),
    timingOptions,
  );
  if (narrationExpected && finalMin.minimumCompositionSeconds > brief.durationSeconds + timingTolerance + 0.05) {
    throw new CapabilityError(
      `Narration timing budget is infeasible: the script needs at least ${finalMin.minimumCompositionSeconds.toFixed(2)}s (estimated narration ${finalMin.estimationSeconds.toFixed(2)}s + lead-in/padding) against a ${brief.durationSeconds}s target ±${timingTolerance}s, even after ${timingRevisions} timing revision(s). Shorten the script or lengthen the target duration; no silent clipping or compression is applied.`,
      false,
      "timing_budget_infeasible",
    );
  }

  return finalizePlan(
    brief,
    profile,
    capabilities,
    value,
    usage,
    blueprint ?? null,
    timingOptions,
    timingRevisions,
    timingNotes,
  );
}

function buildBlueprintPrompt(blueprint: BlueprintPlanContext): string {
  return [
    "CAPABILITY BLUEPRINT (already selected by the intent capability planner; honor it)",
    `Blueprint: ${blueprint.title} — ${blueprint.summary}`,
    "Selected capabilities and their roles:",
    ...blueprint.capabilityRoles.map((item) => `- ${item.id} (${item.type}): ${item.role}`),
    "",
    "Selected skill guidance (apply it to the script, storyboard and visual direction):",
    ...(blueprint.skills.length > 0
      ? blueprint.skills.map((skill) => `- ${skill.name} (${skill.kind}): ${skill.guidance}`)
      : ["- No skills selected."]),
    "",
    "Known gaps (unavailable; do NOT claim or use them in this production):",
    ...(blueprint.missing.length > 0
      ? blueprint.missing.map(
          (item) =>
            `- ${item.name}: ${item.reason}${item.alternatives.length ? ` (native alternatives: ${item.alternatives.join(", ")})` : ""}`,
        )
      : ["- None."]),
    "",
    "Creative direction:",
    `- visualMode: ${blueprint.creativeDirection.visualMode}`,
    `- motionProfile: ${blueprint.creativeDirection.motionProfile}`,
    `- layout: ${blueprint.creativeDirection.layout}`,
    `- narrationMode: ${blueprint.creativeDirection.narrationMode}`,
    blueprint.creativeDirection.styleNotes &&
      `- style notes: ${blueprint.creativeDirection.styleNotes}`,
    "",
    "Stage plan (fixed — the orchestrator executes exactly these stages, in this order):",
    `- ${blueprint.stagePlan.map((stage) => `${stage.key} (${stage.type}, capability ${stage.capability ?? "none"})`).join(" → ")}`,
    "- Stages NOT in the plan will not run. The JSON `stages` field is ignored for this production; return [] for it.",
    blueprint.creativeDirection.layout === "diagram"
      ? [
          "- DIAGRAM LAYOUT (these overrides take precedence over the base RULES and JSON template above):",
          "- Every scene object MUST include an additional `diagram` field with 2–6 concise labelled steps:",
          '  "diagram": { "title": "short diagram title", "steps": [ { "label": "short step label", "detail": "optional short detail" }, ... ] }',
          "- visualDirection should briefly describe the diagram composition; no generated image is used for diagram scenes, so the base rule about describing a still image does not apply.",
          "- The narration and onScreenText should explain the diagram steps; do not refer to an image or photo in the narration.",
          '- Example scene object: { "title": "Step 1", "purpose": "what this scene shows", "narration": "one or two sentences", "onScreenText": "short headline", "visualDirection": "diagram composition note", "cameraInstruction": "static", "durationSeconds": 8, "transitionIn": "fade", "requiredCapabilities": [], "diagram": { "title": "How it works", "steps": [ { "label": "Step one", "detail": "optional" }, { "label": "Step two", "detail": "optional" } ] } }',
        ].join("\n")
      : "",
    blueprint.creativeDirection.motionProfile === "kinetic"
      ? "- MOTION: 2D kinetic presets are applied by the editing stage; write energetic on-screen text and transitions."
      : "",
    blueprint.creativeDirection.narrationMode === "dialogue"
      ? "- NARRATION: dialogue mode; write narration so distinct characters speak (prefix lines with the speaker name, e.g. 'Maya: ...'), keeping each scene focused on one exchange."
      : "- NARRATION: voiceover mode; write narration as a single narrator.",
    "- Storyboard scenes and narration must be consistent with the selected capabilities and creative direction above.",
  ]
    .filter(Boolean)
    .join("\n");
}

function inferStudioKind(scene: DirectorOutput["scenes"][number]): string {
  const explicit = scene.studioKind?.trim();
  if (explicit && (STUDIO_KINDS as readonly string[]).includes(explicit)) return explicit;
  const text = [
    scene.visualDirection,
    scene.onScreenText,
    scene.narration,
    scene.direction?.visualApproach,
    scene.direction?.compositionNotes,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (/whiteboard|hand[- ]drawn|sketch|chalk|doodle|marker/.test(text)) return "whiteboard";
  if (/stick[- ]?figure|stickman|stick figure|character|presenter|mascot|people|person|human/.test(text)) {
    return "stick-figure";
  }
  if (/infographic|chart|graph|statistic|stat |data|percent|bar chart|donut|kpi/.test(text)) {
    return "infographic";
  }
  if (/3d|three\.?js|isometric|2\.5d|parallax|depth/.test(text)) return "three-scene";
  if (/cinematic|documentary|film|camera|landscape|aerial|drone/.test(text)) return "cinematic";
  if (/svg|canvas|generative|data[- ]art/.test(text)) return "svg-canvas";
  if (/two[- ]?d character|2d character|cartoon|animated character/.test(text)) return "two-d-character";
  return "kinetic-typography";
}

function inferHuashuGrammar(scene: DirectorOutput["scenes"][number], studioKind: string | undefined): string {
  const explicit = scene.huashuGrammar?.trim();
  if (explicit && (HUASHU_GRAMMARS as readonly string[]).includes(explicit)) return explicit;
  if (studioKind === "whiteboard") return "y3_whiteboard";
  if (studioKind === "infographic") return "t1_3b1b";
  if (/whiteboard|hand[- ]drawn|sketch|chalk|doodle/.test((scene.visualDirection ?? "").toLowerCase())) {
    return "y3_whiteboard";
  }
  if (/diagram|math|equation|graph|chart|data|statistic|percent/.test((scene.visualDirection ?? "").toLowerCase())) {
    return "t1_3b1b";
  }
  return "y5_kinetic_type";
}

function finalizePlan(
  brief: ProductionBrief,
  profile: ChannelProfileRecord | null,
  capabilities: ReadonlyArray<CapabilityDescriptor & { availability: CapabilityAvailability }>,
  output: DirectorOutput,
  usage: Awaited<ReturnType<typeof completeStructured>>["usage"],
  blueprint: BlueprintPlanContext | null,
  timingOptions: TimingOptions,
  timingRevisions: number,
  timingNotes: string[],
): PlanProductionResult {
  const format = formatFor(brief);
  const availableIds = new Set(
    capabilities.filter((c) => c.availability.available).map((c) => c.id),
  );
  const availableEngines = SCENE_ENGINE_IDS.filter((id) => availableIds.has(id));
  const notes: string[] = [...output.notes, ...timingNotes];
  const allowSceneProduction = brief.includeSceneProduction === true && availableEngines.length > 0;
  const imageAvailable = availableIds.has("image.generate");
  const allowImages = brief.includeImages !== false && imageAvailable;
  const narrationExpected =
    brief.includeNarration &&
    (blueprint
      ? blueprint.stagePlan.some((stage) => stage.type === "narration")
      : availableIds.has("audio.narration"));

  if (blueprint) {
    notes.push(`Applied capability blueprint "${blueprint.title}".`);
    if (blueprint.missing.length > 0) {
      notes.push(
        `Blueprint capability gaps (not selected): ${blueprint.missing.map((item) => item.name).join(", ")}.`.slice(
          0,
          480,
        ),
      );
    }
    if (blueprint.creativeDirection.layout === "diagram") {
      const missingDiagram = output.scenes.filter((scene) => !scene.diagram).length;
      if (missingDiagram > 0) {
        notes.push(
          `${missingDiagram} scene(s) returned no diagram steps; those scenes fall back to the standard headline layout.`.slice(
            0,
            480,
          ),
        );
      }
    }
  }
  const unavailableCapabilities = capabilities.filter((c) => !c.availability.available);
  for (const capability of unavailableCapabilities) {
    notes.push(
      `Capability unavailable: ${capability.id} — ${capability.availability.reason ?? "no provider connected"}`.slice(
        0,
        480,
      ),
    );
  }

  // ── Per-scene production technique assignment ────────────────────────────
  let techniques: string[];
  let imageSceneIndexes: number[] = [];
  let stages: StagePlan[];
  if (blueprint) {
    const assetsSelected = blueprint.stagePlan.some((stage) => stage.type === "assets");
    const mapped = allocateBlueprintSceneTechniques(blueprint, output.scenes.length, assetsSelected);
    techniques = mapped.techniques;
    imageSceneIndexes = mapped.imageSceneIndexes;
    stages = blueprint.stagePlan.map((stage) => ({
      ...stage,
      dependsOn: [...stage.dependsOn],
      input:
        stage.type === "assets"
          ? { ...stage.input, sceneIndexes: imageSceneIndexes }
          : { ...stage.input },
    }));
  } else {
    techniques = output.scenes.map((scene) => {
      const raw = normalizeTechnique(scene.technique);
      if (raw && isSceneEngineId(raw)) {
        if (allowSceneProduction && availableEngines.includes(raw)) return raw;
      } else if (raw === "image.generate") {
        if (allowImages) return raw;
      } else if (raw === "motion.2d") {
        return raw;
      }
      if (allowSceneProduction) {
        return availableEngines.includes("browser.studio") ? "browser.studio" : availableEngines[0]!;
      }
      if (allowImages) return "image.generate";
      return "motion.2d";
    });
    if (allowImages && output.scenes.length > 0 && !techniques.includes("image.generate")) {
      techniques[techniques.length - 1] = "image.generate";
      notes.push("Assigned the final scene to image.generate because generated images were requested.");
    }
    if (allowSceneProduction) {
      // Keep Browser Studio Autopilot bounded to two scenes (the capability cap).
      const studioIndexes = techniques
        .map((technique, index) => (technique === "browser.studio" ? index : -1))
        .filter((index) => index >= 0);
      if (studioIndexes.length > 2) {
        const alternatives = [
          ...availableEngines.filter((engine) => engine !== "browser.studio"),
          "motion.2d",
        ];
        for (let offset = 2; offset < studioIndexes.length; offset += 1) {
          techniques[studioIndexes[offset]!] =
            alternatives[(offset - 2) % alternatives.length] ?? "motion.2d";
        }
        notes.push("Reassigned Browser Studio scenes beyond the Autopilot cap of 2 to other available techniques.");
      }
      // Avoid excessive generated stills when real scene engines exist.
      const imageIndexesNow = techniques
        .map((technique, index) => (technique === "image.generate" ? index : -1))
        .filter((index) => index >= 0);
      const maxImages = Math.max(1, Math.floor(techniques.length / 2));
      if (imageIndexesNow.length > maxImages) {
        const alternatives = [...availableEngines, "motion.2d"];
        let alt = 0;
        for (let offset = maxImages; offset < imageIndexesNow.length; offset += 1) {
          techniques[imageIndexesNow[offset]!] =
            alternatives[alt % alternatives.length] ?? "motion.2d";
          alt += 1;
        }
        notes.push(
          `Reassigned ${imageIndexesNow.length - maxImages} image scene(s) to other available techniques to avoid excessive generated stills.`,
        );
      }
      // Guarantee at least two distinct techniques for 3+ scenes when alternatives exist.
      if (techniques.length >= 3 && new Set(techniques).size < 2 && availableEngines.length > 0) {
        const alternatives = [
          ...availableEngines,
          ...(allowImages ? ["image.generate"] : []),
          "motion.2d",
        ].filter((technique) => technique !== techniques[0]);
        if (alternatives.length > 0) {
          const targetIndex = Math.min(1, techniques.length - 1);
          techniques[targetIndex] = alternatives[0]!;
          notes.push("Applied a technique-variety fallback to avoid repeating one engine in every scene.");
        }
      }
    }
    imageSceneIndexes = techniques
      .map((technique, index) => (technique === "image.generate" ? index : -1))
      .filter((index) => index >= 0);
    const groupsMap = new Map<SceneEngineId, number[]>();
    techniques.forEach((technique, index) => {
      if (isSceneEngineId(technique)) {
        const list = groupsMap.get(technique) ?? [];
        list.push(index);
        groupsMap.set(technique, list);
      }
    });
    const groups: TechniqueStageGroup[] = [...groupsMap.entries()]
      .sort((a, b) => (a[1][0] ?? 0) - (b[1][0] ?? 0))
      .map(([engine, sceneIndexes]) => ({ engine, sceneIndexes }));
    // Resolve Browser Studio kinds (distinct kinds for multiple browser.studio scenes).
    const usedKinds = new Set<string>();
    for (const group of groups) {
      if (group.engine === "browser.studio") {
        group.studioKindByScene = {};
        const fallbackKinds = ["stick-figure", "kinetic-typography", "infographic", "whiteboard", "cinematic", "svg-canvas"];
        for (const index of group.sceneIndexes) {
          const scene = output.scenes[index]!;
          let kind = inferStudioKind(scene);
          if (usedKinds.has(kind)) {
            const alternate = fallbackKinds.find((candidate) => !usedKinds.has(candidate));
            kind = alternate ?? kind;
          }
          usedKinds.add(kind);
          group.studioKindByScene[String(index)] = kind;
        }
      }
      if (group.engine === "huashu.motion") {
        group.huashuGrammarByScene = {};
        for (const index of group.sceneIndexes) {
          const scene = output.scenes[index]!;
          const inferredStudioKind = scene.studioKind?.trim() || undefined;
          group.huashuGrammarByScene[String(index)] = inferHuashuGrammar(scene, inferredStudioKind);
        }
      }
    }
    const includeResearch = brief.includeResearch === true && availableIds.has("research.web");
    const includeNarration = narrationExpected;
    const includeAssets = allowImages && imageSceneIndexes.length > 0;
    stages = buildStagesFromTechniques({
      brief,
      groups,
      imageSceneIndexes,
      includeResearch,
      includeNarration,
      includeAssets,
      fps: format.fps,
    });
  }

  // ── Duration allocation & timing report ──────────────────────────────────
  const timingNarration = output.scenes.map((scene) =>
    narrationExpected ? scene.narration : "",
  );
  const timingInputs = output.scenes.map((scene, index) => ({
    title: scene.title,
    narration: timingNarration[index]!,
    transitionIn: scene.transitionIn,
  }));
  const allocation = allocateSceneDurations(timingInputs, timingOptions);
  const budgets = wordBudgets(timingInputs, timingOptions);
  const minimumInfo = minCompositionSecondsForNarration(
    timingNarration,
    output.scenes.map((scene) => scene.transitionIn),
    timingOptions,
  );
  if (
    narrationExpected &&
    minimumInfo.minimumCompositionSeconds > timingOptions.targetSeconds + timingOptions.toleranceSeconds + 0.05
  ) {
    throw new CapabilityError(
      `Narration timing budget is infeasible after allocation: minimum composition ${minimumInfo.minimumCompositionSeconds.toFixed(2)}s vs target ${timingOptions.targetSeconds}s ±${timingOptions.toleranceSeconds}s.`,
      false,
      "timing_budget_infeasible",
    );
  }
  const plannedCompositionSeconds = allocation.plannedCompositionSeconds;
  const plannedDeviation = plannedCompositionSeconds - timingOptions.targetSeconds;
  const timingStatus: "within_target" | "within_tolerance" | "overrun" =
    Math.abs(plannedDeviation) <= 0.05
      ? "within_target"
      : Math.abs(plannedDeviation) <= timingOptions.toleranceSeconds + 1e-6
        ? "within_tolerance"
        : "overrun";
  if (timingStatus === "overrun") {
    throw new CapabilityError(
      `Planned composition ${plannedCompositionSeconds.toFixed(2)}s exceeds the ${timingOptions.targetSeconds}s target ±${timingOptions.toleranceSeconds}s tolerance.`,
      false,
      "timing_budget_infeasible",
    );
  }
  const durations = output.scenes.map((_, index) => allocation.sceneDurationsSeconds[index] ?? 5);
  const stagesTechniques = techniques;
  const scenes: StoryboardScene[] = output.scenes.map((scene, index) => {
    const technique = stagesTechniques[index] ?? "motion.2d";
    const studioKind = technique === "browser.studio" ? inferStudioKind(scene) : undefined;
    const huashuGrammar = technique === "huashu.motion" ? inferHuashuGrammar(scene, studioKind) : undefined;
    const rawDirection = scene.direction ?? {
      narrativePurpose: "",
      visualApproach: "",
      motionNotes: "",
      compositionNotes: "",
      transitionOut: "",
      pacing: "",
      narrationRelationship: "",
    };
    const nextTransition = output.scenes[index + 1]?.transitionIn;
    const direction = {
      narrativePurpose: rawDirection.narrativePurpose || scene.purpose || scene.title,
      visualApproach: rawDirection.visualApproach || scene.visualDirection || "",
      motionNotes: rawDirection.motionNotes || scene.cameraInstruction || "",
      compositionNotes:
        rawDirection.compositionNotes ||
        "Keep the focal subject inside safe margins; readable type with clear hierarchy and contrast.",
      transitionOut:
        rawDirection.transitionOut ||
        (index < output.scenes.length - 1 ? (nextTransition ?? "cut") : "cut"),
      pacing: rawDirection.pacing || "",
      narrationRelationship: rawDirection.narrationRelationship || "",
    };
    const required = scene.requiredCapabilities.filter((id) => availableIds.has(id));
    if (isSceneEngineId(technique) && !required.includes(technique)) required.unshift(technique);
    if (technique === "image.generate" && !required.includes("image.generate")) {
      required.unshift("image.generate");
    }
    return {
      id: `scene-${index + 1}`,
      title: scene.title.slice(0, 160),
      purpose: scene.purpose,
      productionTechnique: technique,
      ...(studioKind ? { studioKind } : {}),
      ...(huashuGrammar ? { huashuGrammar } : {}),
      direction,
      shots: [
        {
          id: `scene-${index + 1}-shot-1`,
          narration: scene.narration,
          durationSeconds: durations[index] ?? 5,
          visualDirection: scene.visualDirection,
          cameraInstruction: scene.cameraInstruction,
          onScreenText: scene.onScreenText,
          assets: [],
          transitionIn: scene.transitionIn,
          requiredCapabilities: required.slice(0, 8),
          ...(scene.diagram ? { diagram: scene.diagram } : {}),
        },
      ],
    };
  });
  const totalDurationSeconds = scenes.reduce((sum, scene) => sum + sceneDurationSeconds(scene), 0);
  const plannedCapabilityIds = stages
    .map((stage) => stage.capability)
    .filter((capabilityId): capabilityId is string => Boolean(capabilityId));
  const unavailableUsed = plannedCapabilityIds.filter((capabilityId) => !availableIds.has(capabilityId));
  if (unavailableUsed.length > 0) {
    notes.push(
      `Planned stages with unavailable capabilities will be skipped with a reason: ${[...new Set(unavailableUsed)].join(", ")}.`.slice(
        0,
        480,
      ),
    );
  }
  const storyboard = storyboardSchema.parse({
    title: output.title,
    summary: output.summary,
    aspectRatio: brief.aspectRatio,
    totalDurationSeconds,
    scenes,
    requiredCapabilities: [
      ...new Set([
        "text.generate",
        ...plannedCapabilityIds,
        ...scenes.flatMap((scene) => scene.shots.flatMap((shot) => shot.requiredCapabilities)),
      ]),
    ],
    timing: {
      targetSeconds: timingOptions.targetSeconds,
      toleranceSeconds: timingOptions.toleranceSeconds,
      estimatedNarrationSeconds: allocation.estimatedNarrationSeconds,
      plannedCompositionSeconds,
      wordBudgetTotal: budgets.totalWords,
      wordBudgets: budgets.perSceneWords,
      estimatedNarrationByScene: allocation.estimatedNarrationSecondsByScene,
      revisions: timingRevisions,
      status: timingStatus,
    },
  });
  const plan = productionPlanSchema.parse({
    title: output.title,
    summary: output.summary,
    format,
    stages,
    capabilities: [
      ...new Set([
        "text.generate",
        ...stages.map((stage) => stage.capability ?? ""),
        ...(blueprint ? blueprint.capabilityRoles.map((item) => item.id) : []),
      ]),
    ]
      .filter(Boolean)
      .slice(0, 24),
    fallbacks: blueprint?.fallbacks ?? [],
    director: {
      mode: "ai",
      model: usage.model,
      llm: usage.llmLabel,
      notes: notes.slice(0, 20).map((note) => note.slice(0, 480)),
      usage: usage.usage,
      costUsd: usage.costUsd,
    },
  });
  void profile;
  void brief;
  return { plan, storyboard };
}

/** Builds the capability discovery list the Director plans against. */
export async function discoverCapabilities(
  registry: CapabilityRegistry,
  workspaceId: string,
): Promise<Array<CapabilityDescriptor & { availability: CapabilityAvailability }>> {
  return registry.discover({ workspaceId });
}

/** Convenience re-export for tests and services. */
export { productionBriefSchema };
