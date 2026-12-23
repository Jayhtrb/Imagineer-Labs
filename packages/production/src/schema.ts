import { ASPECT_RATIOS, PLATFORM_IDS } from "@imagineer/director";
import { z } from "zod";

/**
 * Production orchestration contracts. Everything persisted in
 * `production_runs` / `production_stages` / `channel_profiles` is validated
 * here before it is written, so future engines can rely on the same shapes.
 */

// ─── Enums ─────────────────────────────────────────────────────────────────

export const RUN_STATUSES = [
  "planning",
  "running",
  "awaiting_review",
  "failed",
  "canceled",
] as const;
export type ProductionRunStatus = (typeof RUN_STATUSES)[number];

export const STAGE_STATUSES = [
  "pending",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "skipped",
  "canceled",
] as const;
export type StageStatus = (typeof STAGE_STATUSES)[number];

export const STAGE_TYPES = [
  "creative_brief",
  "research",
  "script",
  "storyboard",
  "assets",
  "scene_production",
  "narration",
  "editing",
  "render",
  "quality_check",
  "delivery",
] as const;
export type StageType = (typeof STAGE_TYPES)[number];

export const CAPABILITY_KINDS = [
  "text",
  "image",
  "video",
  "audio",
  "render",
  "animation",
  "analysis",
  "discovery",
  "skill",
  "model",
  "integration",
  "workflow",
  "agent",
  "automation",
] as const;
export type CapabilityKind = (typeof CAPABILITY_KINDS)[number];

export const EVENT_LEVELS = ["info", "warn", "error"] as const;
export type EventLevel = (typeof EVENT_LEVELS)[number];

export const BRIEF_FLAGS = [
  "includeImages",
  "includeNarration",
  "includeResearch",
  "includeSceneProduction",
  "includeMusic",
] as const;
export type BriefFlag = (typeof BRIEF_FLAGS)[number];

export const TRANSITIONS = ["cut", "fade", "slide", "wipe", "zoom"] as const;
export type TransitionKind = (typeof TRANSITIONS)[number];

export const ASSET_ROLES = [
  "background",
  "character",
  "logo",
  "overlay",
  "music",
  "sfx",
  "reference",
] as const;
export type AssetRole = (typeof ASSET_ROLES)[number];

export const CHANNEL_PROFILE_STATUSES = ["draft", "approved"] as const;
export type ChannelProfileStatus = (typeof CHANNEL_PROFILE_STATUSES)[number];

export function isTerminalStageStatus(status: StageStatus): boolean {
  return (
    status === "succeeded" || status === "failed" || status === "skipped" || status === "canceled"
  );
}

export function isTerminalRunStatus(status: ProductionRunStatus): boolean {
  return status === "awaiting_review" || status === "failed" || status === "canceled";
}

// ─── Channel profiles ──────────────────────────────────────────────────────

export const DEFAULT_VISUAL_STYLE = {
  palette: [] as string[],
  motion: "",
  typography: "",
  notes: "",
};

export const DEFAULT_NARRATION_PREFERENCES = {
  enabled: true,
  connectionId: null as string | null,
  voiceId: null as string | null,
  voiceName: null as string | null,
  modelId: null as string | null,
  pace: "measured" as const,
  notes: "",
};

export const channelProfileContentSchema = z.object({
  identity: z.string().trim().max(500).default(""),
  audience: z.string().trim().max(500).default(""),
  tone: z.string().trim().max(200).default(""),
  language: z.string().trim().min(2).max(20).default("en"),
  defaultPlatform: z.enum(PLATFORM_IDS).default("youtube"),
  defaultDurationSeconds: z.number().int().min(5).max(600).default(60),
  aspectRatio: z.enum(ASPECT_RATIOS).default("16:9"),
  visualStyle: z
    .object({
      palette: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
      motion: z.string().trim().max(300).default(""),
      typography: z.string().trim().max(300).default(""),
      notes: z.string().trim().max(1000).default(""),
    })
    .default(DEFAULT_VISUAL_STYLE),
  narration: z
    .object({
      enabled: z.boolean().default(true),
      connectionId: z.uuid().nullable().default(null),
      voiceId: z.string().trim().max(200).nullable().default(null),
      voiceName: z.string().trim().max(200).nullable().default(null),
      modelId: z.string().trim().max(120).nullable().default(null),
      pace: z.enum(["slow", "measured", "brisk"]).default("measured"),
      notes: z.string().trim().max(500).default(""),
    })
    .default(DEFAULT_NARRATION_PREFERENCES),
  formats: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
        label: z.string().trim().min(1).max(80),
        platform: z.enum(PLATFORM_IDS),
        aspectRatio: z.enum(ASPECT_RATIOS),
        durationSeconds: z.number().int().min(5).max(600),
      }),
    )
    .max(12)
    .default([]),
  recurringAssets: z
    .array(
      z.object({
        assetId: z.uuid(),
        role: z.enum(["logo", "intro", "outro", "character", "music", "sfx", "reference"]),
        label: z.string().trim().max(120).optional(),
      }),
    )
    .max(20)
    .default([]),
  rules: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
});
export type ChannelProfileContent = z.infer<typeof channelProfileContentSchema>;

export const channelProfileInputSchema = z.object({
  name: z.string().trim().min(2, "Give the channel a name.").max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,48}$/, "Use lowercase letters, numbers and dashes.")
    .optional(),
  content: channelProfileContentSchema,
});
export type ChannelProfileInput = z.input<typeof channelProfileInputSchema>;

export interface ChannelProfileRecord {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  version: number;
  status: ChannelProfileStatus;
  content: ChannelProfileContent;
  approvedAt: string | null;
  approvedBy: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export function slugifyChannelName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug.length >= 2 ? slug : `channel-${Math.random().toString(36).slice(2, 8)}`;
}

// ─── Brief ─────────────────────────────────────────────────────────────────

export const productionBriefSchema = z.object({
  topic: z.string().trim().min(3, "Describe the topic in at least 3 characters.").max(500),
  creativeBrief: z.string().trim().max(5000).optional(),
  platform: z.enum(PLATFORM_IDS).default("youtube"),
  aspectRatio: z.enum(ASPECT_RATIOS).default("16:9"),
  durationSeconds: z
    .number()
    .int()
    .min(10, "Productions need at least 10 seconds.")
    .max(600)
    .default(60),
  audience: z.string().trim().max(300).optional(),
  tone: z.string().trim().max(200).optional(),
  language: z.string().trim().max(20).optional(),
  includeImages: z.boolean().default(true),
  includeNarration: z.boolean().default(true),
  includeResearch: z.boolean().default(false),
  includeSceneProduction: z.boolean().default(false),
  /** Wave 1.4: add the procedural music bed (existing synth engine; no external music provider). */
  includeMusic: z.boolean().default(false),
  autopilot: z.boolean().default(true),
  channelProfileId: z.uuid().nullable().optional(),
  /** Optional per-production duration tolerance; otherwise env/default applies. */
  durationToleranceSeconds: z.number().min(0).max(120).optional(),
  /** Explicit opt-in required before mock/test provider output may be accepted. */
  allowTestProviders: z.boolean().default(false),
});
export type ProductionBrief = z.infer<typeof productionBriefSchema>;

// ─── Storyboard / scenes / shots ───────────────────────────────────────────

const idPattern = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const shotDiagramStepSchema = z.object({
  label: z.string().trim().min(1).max(80),
  detail: z.string().trim().max(160).default(""),
});
export type ShotDiagramStep = z.infer<typeof shotDiagramStepSchema>;

/** Optional native diagram content for a shot (rendered by the editing stage). */
export const shotDiagramSchema = z.object({
  title: z.string().trim().max(120).default(""),
  steps: z.array(shotDiagramStepSchema).min(2).max(6),
});
export type ShotDiagram = z.infer<typeof shotDiagramSchema>;

export const shotSchema = z.object({
  id: z.string().regex(idPattern, "Shot ids use lowercase letters, numbers, - or _."),
  narration: z.string().trim().max(4000).default(""),
  durationSeconds: z.number().min(1).max(120),
  visualDirection: z.string().trim().max(1500).default(""),
  cameraInstruction: z.string().trim().max(500).default(""),
  onScreenText: z.string().trim().max(300).default(""),
  assets: z
    .array(
      z.object({
        assetId: z.uuid(),
        role: z.enum(ASSET_ROLES),
      }),
    )
    .max(12)
    .default([]),
  transitionIn: z.enum(TRANSITIONS).default("fade"),
  requiredCapabilities: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
  /** Optional diagram steps for diagram-led scenes (native shape/text layout). */
  diagram: shotDiagramSchema.optional(),
});
export type Shot = z.infer<typeof shotSchema>;

/** Wave 1.3 — AI Director creative direction for one scene. */
export const sceneDirectionSchema = z.object({
  narrativePurpose: z.string().trim().max(600).default(""),
  visualApproach: z.string().trim().max(1000).default(""),
  motionNotes: z.string().trim().max(600).default(""),
  compositionNotes: z.string().trim().max(600).default(""),
  transitionOut: z.string().trim().max(160).default(""),
  pacing: z.string().trim().max(240).default(""),
  narrationRelationship: z.string().trim().max(600).default(""),
});
export type SceneDirection = z.infer<typeof sceneDirectionSchema>;

export const storyboardSceneSchema = z.object({
  id: z.string().regex(idPattern, "Scene ids use lowercase letters, numbers, - or _."),
  title: z.string().trim().min(1).max(160),
  purpose: z.string().trim().max(500).default(""),
  shots: z.array(shotSchema).min(1).max(6),
  /** Wave 1.3 per-scene production technique (browser engine id, image.generate or native). */
  productionTechnique: z.string().trim().max(80).optional(),
  /** Browser Studio template kind when productionTechnique is browser.studio. */
  studioKind: z.string().trim().max(40).optional(),
  /** Explicit Huashu grammar for this scene when productionTechnique is huashu.motion. */
  huashuGrammar: z.string().trim().max(40).optional(),
  /** Wave 1.4: Director-selected fallback technique if the primary engine fails. */
  fallbackTechnique: z.string().trim().max(80).optional(),
  fallbackReason: z.string().trim().max(300).optional(),
  fallbackSelectedBy: z.enum(["director-fallback", "orchestrator-policy"]).optional(),
  direction: sceneDirectionSchema.optional(),
});
export type StoryboardScene = z.infer<typeof storyboardSceneSchema>;

/** Wave 1.3 duration planning report persisted with the storyboard. */
export const storyboardTimingSchema = z.object({
  targetSeconds: z.number().min(0),
  toleranceSeconds: z.number().min(0),
  estimatedNarrationSeconds: z.number().min(0),
  actualNarrationSeconds: z.number().min(0).nullable().optional(),
  plannedCompositionSeconds: z.number().min(0),
  wordBudgetTotal: z.number().int().min(0).optional(),
  wordBudgets: z.array(z.number().int().min(0)).max(40).optional(),
  estimatedNarrationByScene: z.array(z.number().min(0)).max(40).optional(),
  revisions: z.number().int().min(0).max(8).optional(),
  status: z.enum(["within_target", "within_tolerance", "overrun", "unknown"]).optional(),
});
export type StoryboardTiming = z.infer<typeof storyboardTimingSchema>;

export const storyboardSchema = z.object({
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(1200).default(""),
  aspectRatio: z.enum(ASPECT_RATIOS).default("16:9"),
  totalDurationSeconds: z.number().min(1).max(3600),
  scenes: z.array(storyboardSceneSchema).min(1).max(40),
  requiredCapabilities: z.array(z.string().trim().min(1).max(80)).max(24).default([]),
  timing: storyboardTimingSchema.optional(),
});
export type Storyboard = z.infer<typeof storyboardSchema>;

export function sceneDurationSeconds(scene: StoryboardScene): number {
  return scene.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0);
}

export function storyboardDurationSeconds(storyboard: Storyboard): number {
  return storyboard.scenes.reduce((sum, scene) => sum + sceneDurationSeconds(scene), 0);
}

// ─── Production plan / stages ──────────────────────────────────────────────

export const stageConditionSchema = z
  .object({
    capability: z.string().trim().min(1).max(80).optional(),
    briefOption: z.enum(BRIEF_FLAGS).optional(),
  })
  .strict();
export type StageCondition = z.infer<typeof stageConditionSchema>;

export const stagePlanSchema = z.object({
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]{1,48}$/, "Stage keys use lowercase letters, numbers and underscores."),
  type: z.enum(STAGE_TYPES),
  title: z.string().trim().min(1).max(160),
  capability: z.string().trim().min(1).max(80).nullable().default(null),
  dependsOn: z.array(z.string()).max(20).default([]),
  required: z.boolean().default(true),
  condition: stageConditionSchema.optional(),
  maxAttempts: z.number().int().min(1).max(5).default(2),
  input: z.record(z.string(), z.unknown()).default({}),
});
export type StagePlan = z.infer<typeof stagePlanSchema>;

/** Returns human-readable graph errors; empty means valid. */
export function validateStageGraph(
  stages: readonly { key: string; dependsOn: readonly string[] }[],
): string[] {
  const errors: string[] = [];
  const byKey = new Map(stages.map((stage) => [stage.key, stage]));
  const seen = new Set<string>();
  for (const stage of stages) {
    if (seen.has(stage.key)) errors.push(`Duplicate stage key "${stage.key}".`);
    seen.add(stage.key);
  }
  for (const stage of stages) {
    for (const dep of stage.dependsOn) {
      if (dep === stage.key) errors.push(`Stage "${stage.key}" depends on itself.`);
      else if (!byKey.has(dep))
        errors.push(`Stage "${stage.key}" depends on unknown stage "${dep}".`);
    }
  }
  const state = new Map<string, "visiting" | "done">();
  const visit = (key: string, trail: string[]): void => {
    const mark = state.get(key);
    if (mark === "done") return;
    if (mark === "visiting") {
      errors.push(`Dependency cycle: ${[...trail, key].join(" → ")}.`);
      return;
    }
    state.set(key, "visiting");
    for (const dep of byKey.get(key)?.dependsOn ?? []) {
      if (byKey.has(dep)) visit(dep, [...trail, key]);
    }
    state.set(key, "done");
  };
  for (const stage of stages) visit(stage.key, []);
  return errors;
}

export const usageRecordSchema = z.object({
  provider: z.string().trim().min(1).max(80),
  model: z.string().trim().max(200).nullable().default(null),
  operation: z.string().trim().min(1).max(80),
  unit: z.enum(["tokens", "characters", "seconds", "images"]),
  input: z.number().int().min(0).default(0),
  output: z.number().int().min(0).default(0),
  /** Only ever set from a known price or a provider-reported amount. */
  costUsd: z.number().min(0).nullable().default(null),
  providerRequestId: z.string().trim().max(200).optional(),
});
export type UsageRecord = z.infer<typeof usageRecordSchema>;

/** Per-run budget limits. Unknown provider pricing blocks a cost cap unless explicitly allowed. */
export const productionBudgetSchema = z.object({
  maxCostUsd: z.number().min(0).nullable().optional(),
  allowUnknownCosts: z.boolean().default(false),
  maxTokens: z.number().int().min(0).nullable().optional(),
  maxImages: z.number().int().min(0).nullable().optional(),
  maxNarrationCharacters: z.number().int().min(0).nullable().optional(),
});
export type ProductionBudget = z.infer<typeof productionBudgetSchema>;

/** Model/provider fallback options the blueprint identified for a role. */
export const productionFallbackOptionSchema = z.object({
  entryId: z.string().min(2).max(180),
  provider: z.string().max(80),
  model: z.string().max(200),
  connectionId: z.string().max(200).nullable().default(null),
  /** False for mock/test providers; production runs never silently use them. */
  productionGrade: z.boolean().default(true),
});
export type ProductionFallbackOption = z.infer<typeof productionFallbackOptionSchema>;

export const productionModelFallbackSchema = z.object({
  role: z.enum(["planning", "image", "voice"]),
  options: z.array(productionFallbackOptionSchema).max(8).default([]),
});
export type ProductionModelFallback = z.infer<typeof productionModelFallbackSchema>;

/** Wave 1.4: an explicit, recorded Autopilot recovery decision. */
export const recoveryDecisionSchema = z.object({
  at: z.string(),
  stageKey: z.string().trim().min(1).max(80),
  scenes: z.array(z.number().int().min(0)).max(40).default([]),
  fromCapability: z.string().max(80).nullable().default(null),
  toCapabilities: z.array(z.string().max(80)).max(8).default([]),
  cause: z.string().max(800).default(""),
  reason: z.string().max(800).default(""),
  selectedBy: z.enum(["director-fallback", "orchestrator-policy"]).default("orchestrator-policy"),
  items: z
    .array(
      z.object({
        sceneIndex: z.number().int().min(0),
        from: z.string().max(80),
        to: z.string().max(80),
        fallbackReason: z.string().max(300).default(""),
      }),
    )
    .max(40)
    .default([]),
});
export type RecoveryDecision = z.infer<typeof recoveryDecisionSchema>;

export const productionPlanSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().max(1200).default(""),
    format: z.object({
      platform: z.enum(PLATFORM_IDS),
      aspectRatio: z.enum(ASPECT_RATIOS),
      width: z.number().int().min(16).max(7680),
      height: z.number().int().min(16).max(7680),
      fps: z.number().int().min(1).max(60),
      durationSeconds: z.number().min(1).max(3600),
    }),
    stages: z.array(stagePlanSchema).min(2).max(24),
    capabilities: z.array(z.string()).max(24).default([]),
    /** Compatible provider/model fallbacks identified by the blueprint at plan time. */
    fallbacks: z.array(productionModelFallbackSchema).max(3).default([]),
    /** Wave 1.4: fallback decisions applied after stage failures (bounded). */
    recovery: z.array(recoveryDecisionSchema).max(4).default([]),
    director: z.object({
      mode: z.enum(["ai"]),
      model: z.string().max(200).nullable().default(null),
      llm: z.string().max(300).nullable().default(null),
      notes: z.array(z.string().max(500)).max(20).default([]),
      /** Planning call usage (recorded via the API Hub as well). */
      usage: z.array(usageRecordSchema).max(20).default([]),
      costUsd: z.number().min(0).nullable().default(null),
    }),
  })
  .superRefine((plan, ctx) => {
    for (const error of validateStageGraph(plan.stages)) {
      ctx.addIssue({ code: "custom", message: error, path: ["stages"] });
    }
  });
export type ProductionPlan = z.infer<typeof productionPlanSchema>;

// ─── Usage, cost, deliverables, events ─────────────────────────────────────

export const deliverableSchema = z.object({
  kind: z.enum([
    "video",
    "poster",
    "subtitles",
    "storyboard",
    "script",
    "audio",
    "image",
    "package",
  ]),
  title: z.string().trim().min(1).max(200),
  assetId: z.uuid().optional(),
  bucket: z.string().max(80).optional(),
  path: z.string().max(500).optional(),
  renderJobId: z.uuid().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type Deliverable = z.infer<typeof deliverableSchema>;

export const productionEventSchema = z.object({
  runId: z.string(),
  stageKey: z.string().max(80).nullable(),
  level: z.enum(EVENT_LEVELS),
  type: z.string().max(80),
  message: z.string().max(2000),
  data: z.record(z.string(), z.unknown()).default({}),
  createdAt: z.string().optional(),
});
export type ProductionEventRecord = z.infer<typeof productionEventSchema>;

// ─── Persisted rows ────────────────────────────────────────────────────────

export interface ProductionRunRecord {
  id: string;
  workspaceId: string;
  projectId: string;
  /** Capability blueprint the run was created from, when any. */
  blueprintId: string | null;
  /** Per-run budget limits (defaults to unlimited). */
  budget: ProductionBudget;
  /** Set when this run was created by re-planning a failed run. */
  replannedFromRunId: string | null;
  /**
   * Usage carried into this run's budget: blueprint planning (and, for
   * re-planned runs, all usage of the failed run plus the re-plan blueprint).
   * Summed with plan/stage usage by the budget preflight.
   */
  budgetCarryover: UsageRecord[];
  channelProfileId: string | null;
  channelProfileVersion: number | null;
  title: string;
  topic: string;
  brief: ProductionBrief;
  status: ProductionRunStatus;
  progress: number;
  currentStage: string | null;
  plan: ProductionPlan | null;
  storyboard: Storyboard | null;
  deliverables: Deliverable[];
  error: string | null;
  cancelRequestedAt: string | null;
  lockedBy: string | null;
  lockedAt: string | null;
  createdBy: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductionStageRecord {
  id: string;
  runId: string;
  key: string;
  type: StageType;
  title: string;
  capability: string | null;
  dependsOn: string[];
  required: boolean;
  condition: StageCondition | null;
  maxAttempts: number;
  /** Display/order position in the stage plan (optional on legacy records). */
  position?: number;
  status: StageStatus;
  attempt: number;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  error: string | null;
  errorRetryable: boolean | null;
  provider: string | null;
  model: string | null;
  usage: UsageRecord[];
  costUsd: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductionAssetRecord {
  id: string;
  workspaceId: string;
  projectId: string;
  runId: string | null;
  kind: "image" | "video" | "audio" | "character" | "animation" | "other";
  name: string;
  storageBucket: string | null;
  storagePath: string | null;
  libraryAssetId: string | null;
  mimeType: string | null;
  bytes: number | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  provenance: Record<string, unknown>;
  ownerId: string | null;
  createdAt: string;
}

/** Adds small tolerant defaults used by the planner / web forms. */
export function resolveStoryboardIds(storyboard: Storyboard): Storyboard {
  const scenes = storyboard.scenes.map((scene, sceneIndex) => {
    const sceneId = scene.id || `scene-${sceneIndex + 1}`;
    return {
      ...scene,
      id: sceneId,
      shots: scene.shots.map((shot, shotIndex) => ({
        ...shot,
        id: shot.id || `${sceneId}-shot-${shotIndex + 1}`,
      })),
    };
  });
  return {
    ...storyboard,
    scenes,
    totalDurationSeconds: storyboardDurationSeconds({ ...storyboard, scenes }),
  };
}
