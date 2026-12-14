import "server-only";

import {
  CapabilityRegistry,
  productionPlanSchema,
  productionBriefSchema,
  sceneDurationSeconds,
  storyboardSchema,
  type CapabilityAvailability,
  type CapabilityDescriptor,
  type ChannelProfileRecord,
  type ProductionBrief,
  type ProductionPlan,
  type StagePlan,
  type StageType,
  type Storyboard,
  type StoryboardScene,
} from "@imagineer/production";
import { PLATFORM_PRESETS } from "@imagineer/director";
import { z } from "zod";
import type { DB } from "@/lib/video/service";
import { completeStructured } from "./llm";

/** What the AI Director must return (validated + repaired once on mismatch). */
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
});

const directorOutputSchema = z.object({
  title: z.string().trim().min(3).max(140),
  summary: z.string().trim().max(600).default(""),
  scenes: z.array(directorSceneSchema).min(2).max(12),
  stages: z
    .array(z.enum(["research", "assets", "scene_production", "narration"]))
    .max(8)
    .default([]),
  notes: z.array(z.string().max(400)).max(8).default([]),
});
type DirectorOutput = z.infer<typeof directorOutputSchema>;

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

const STAGE_ORDER: StageType[] = [
  "creative_brief",
  "research",
  "script",
  "storyboard",
  "scene_production",
  "editing",
  "assets",
  "narration",
  "render",
  "quality_check",
  "delivery",
];

const REQUIRED_STAGES: StageType[] = [
  "creative_brief",
  "script",
  "storyboard",
  "editing",
  "render",
  "quality_check",
  "delivery",
];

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

function normalizeDurations(seconds: number[], target: number): number[] {
  if (seconds.length === 0) return [];
  const safe = seconds.map((value) =>
    Number.isFinite(value) && value > 0 ? value : target / seconds.length,
  );
  const total = safe.reduce((sum, value) => sum + value, 0);
  const scale = total > 0 ? target / total : 1;
  const rounded = safe.map((value) => Math.max(1, Math.round(value * scale * 2) / 2));
  const sum = rounded.reduce((a, b) => a + b, 0);
  const diff = Math.round((target - sum) * 2) / 2;
  if (diff !== 0) {
    const last = rounded.length - 1;
    rounded[last] = Math.max(1, Math.min(120, Math.round((rounded[last]! + diff) * 2) / 2));
  }
  return rounded;
}

function buildStages(include: ReadonlySet<StageType>, brief: ProductionBrief): StagePlan[] {
  const has = (type: StageType) => include.has(type);
  const deps: Record<StageType, StageType[]> = {
    creative_brief: [],
    research: ["creative_brief"],
    script: ["creative_brief", ...(has("research") ? (["research"] as StageType[]) : [])],
    storyboard: ["script"],
    scene_production: ["storyboard"],
    // Editing builds the composition first; image generation and narration then
    // attach to it (Visual Asset Studio inserts images into existing scenes and
    // the Voice Engine places takes on the composition timeline).
    editing: [
      "storyboard",
      ...(has("scene_production") ? (["scene_production"] as StageType[]) : []),
    ],
    assets: ["editing"],
    narration: ["editing"],
    render: [
      "editing",
      ...(has("assets") ? (["assets"] as StageType[]) : []),
      ...(has("narration") ? (["narration"] as StageType[]) : []),
    ],
    quality_check: ["render"],
    delivery: ["quality_check"],
  };
  const conditional: Partial<Record<StageType, StagePlan["condition"]>> = {
    research: { capability: "research.web" },
    scene_production: { capability: "video.generate" },
  };
  const stages: StagePlan[] = [];
  for (const type of STAGE_ORDER) {
    if (!has(type)) continue;
    const meta = STAGE_META[type];
    stages.push({
      key: type,
      type,
      title: meta.title,
      capability: meta.capability,
      dependsOn: deps[type],
      required: !meta.optional,
      ...(conditional[type] ? { condition: conditional[type] } : {}),
      maxAttempts: type === "render" ? 2 : 2,
      input: {},
    });
  }
  void brief;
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

export interface PlanProductionInput {
  db: DB;
  workspaceId: string;
  brief: ProductionBrief;
  profile: ChannelProfileRecord | null;
  capabilities: ReadonlyArray<CapabilityDescriptor & { availability: CapabilityAvailability }>;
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
  const { brief, profile, capabilities } = input;
  const format = formatFor(brief);

  const prompt = [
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
    "PRODUCTION STAGES",
    "Required stages (always run, in this order): creative_brief → script → storyboard → editing → render → quality_check → delivery.",
    "Optional stages (choose the ones you need in the JSON `stages` array):",
    "- research: web research before the script (capability: research.web)",
    "- assets: generate and place scene images (capability: image.generate)",
    "- scene_production: AI video / 3D scene production (capability: video.generate)",
    "- narration: voiceover narration placed on the timeline (capability: audio.narration)",
    "",
    "WHAT TO RETURN (JSON object only)",
    `{
  "title": "short production title",
  "summary": "one or two sentence creative summary",
  "scenes": [
    {
      "title": "short scene title",
      "purpose": "what this scene teaches or achieves",
      "narration": "exact voiceover line(s) for this scene, at ~2.5 spoken words per second",
      "onScreenText": "short headline shown on screen (max 9 words)",
      "visualDirection": "concrete description of the still image/visual for this scene (no text in the image)",
      "cameraInstruction": "camera or motion note",
      "durationSeconds": 10,
      "transitionIn": "fade",
      "requiredCapabilities": ["image.generate"]
    }
  ],
  "stages": ["assets", "narration"],
  "notes": ["optional production notes"]
}`,
    "",
    "RULES",
    `- 3 to 8 scenes; scene durations must sum to roughly ${brief.durationSeconds} seconds.`,
    "- Start with a hook scene that makes the topic compelling; end with a clear takeaway.",
    "- Write narration that is accurate, engaging and fits the duration at ~2.5 words/second.",
    "- onScreenText is short (<= 9 words) and does not repeat the full narration.",
    "- visualDirection must describe a concrete, cinematic still image; never ask for text, captions or logos in the image.",
    "- Keep requiredCapabilities consistent with the capability catalog; never require an UNAVAILABLE capability.",
    "- Include 'assets' in stages when images are requested and image.generate is available; include 'narration' when narration is requested and audio.narration is available.",
    "- Only choose research / scene_production if they are requested and available.",
    "- Respect every channel rule above.",
  ]
    .filter(Boolean)
    .join("\n");

  const { value, usage } = await completeStructured(input.db, input.workspaceId, {
    task: "production.plan",
    system: SYSTEM_PROMPT,
    prompt,
    schema: directorOutputSchema,
    temperature: 0.7,
    maxTokens: 4000,
  });

  return finalizePlan(brief, profile, capabilities, value, usage);
}

function finalizePlan(
  brief: ProductionBrief,
  profile: ChannelProfileRecord | null,
  capabilities: ReadonlyArray<CapabilityDescriptor & { availability: CapabilityAvailability }>,
  output: DirectorOutput,
  usage: Awaited<ReturnType<typeof completeStructured>>["usage"],
): PlanProductionResult {
  const format = formatFor(brief);
  const availableIds = new Set(
    capabilities.filter((c) => c.availability.available).map((c) => c.id),
  );

  // The Director's optional picks, constrained by the brief and stage rules.
  const include = new Set<StageType>(REQUIRED_STAGES);
  if (brief.includeImages && availableIds.has("image.generate")) include.add("assets");
  if (brief.includeNarration && availableIds.has("audio.narration")) include.add("narration");
  if (brief.includeResearch || output.stages.includes("research")) include.add("research");
  if (brief.includeSceneProduction || output.stages.includes("scene_production")) {
    include.add("scene_production");
  }
  const notes: string[] = [...output.notes];
  const omittedByFlags = output.stages.filter((type) => !include.has(type));
  if (omittedByFlags.length > 0) {
    notes.push(
      `Requested stages not run because the brief disables them: ${omittedByFlags.join(", ")}.`,
    );
  }
  const unavailableUsed = [...include]
    .map((type) => STAGE_META[type].capability)
    .filter((capabilityId) => !availableIds.has(capabilityId));
  if (unavailableUsed.length > 0) {
    notes.push(
      `Planned stages with unavailable capabilities will be skipped with a reason: ${[...new Set(unavailableUsed)].join(", ")}.`,
    );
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

  const durations = normalizeDurations(
    output.scenes.map((scene) => scene.durationSeconds),
    brief.durationSeconds,
  );
  const scenes: StoryboardScene[] = output.scenes.map((scene, index) => ({
    id: `scene-${index + 1}`,
    title: scene.title.slice(0, 160),
    purpose: scene.purpose,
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
        requiredCapabilities: scene.requiredCapabilities.filter((id) => availableIds.has(id)),
      },
    ],
  }));
  const totalDurationSeconds = scenes.reduce((sum, scene) => sum + sceneDurationSeconds(scene), 0);
  const stageCapabilities = [...include].map((type) => STAGE_META[type].capability);
  const storyboard = storyboardSchema.parse({
    title: output.title,
    summary: output.summary,
    aspectRatio: brief.aspectRatio,
    totalDurationSeconds,
    scenes,
    requiredCapabilities: [
      ...new Set([
        "text.generate",
        ...stageCapabilities,
        ...scenes.flatMap((scene) => scene.shots.flatMap((shot) => shot.requiredCapabilities)),
      ]),
    ],
  });
  const stages = buildStages(include, brief);
  const plan = productionPlanSchema.parse({
    title: output.title,
    summary: output.summary,
    format,
    stages,
    capabilities: [
      ...new Set(["text.generate", ...stages.map((stage) => stage.capability ?? "")]),
    ].filter(Boolean),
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
