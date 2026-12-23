import "server-only";

import {
  BlueprintResolutionError,
  CapabilityError,
  blueprintFormatSchema,
  directorBlueprintDecisionSchema,
  productionBlueprintSchema,
  resolveBlueprint,
  validateBlueprint,
  type BlueprintFormat,
  type BlueprintStatus,
  type DirectorBlueprintDecision,
  type ProductionBlueprint,
  type ProductionBlueprintRecord,
} from "@imagineer/production";
import { ASPECT_RATIOS, PLATFORM_IDS, PLATFORM_PRESETS } from "@imagineer/director";
import type { Database, Json } from "@/lib/supabase/database.types";
import type { DB } from "@/lib/video/service";
import { cataloguePrompt, loadCapabilityCatalogue, type CapabilityCatalogue } from "./catalogue";
import { completeStructured } from "./llm";
import { resolveChannelProfileForRun } from "./profiles";

type BlueprintRow = Database["public"]["Tables"]["production_blueprints"]["Row"];

const DIMENSIONS: Record<string, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

export interface PlanBlueprintInput {
  workspaceId: string;
  userId: string;
  intent: string;
  platform?: string | null;
  aspectRatio?: string | null;
  durationSeconds?: number | null;
  channelProfileId?: string | null;
}

function resolveFormat(
  input: PlanBlueprintInput,
  profile: Awaited<ReturnType<typeof resolveChannelProfileForRun>>,
): BlueprintFormat {
  const platform = (PLATFORM_IDS as readonly string[]).includes(input.platform ?? "")
    ? (input.platform as BlueprintFormat["platform"])
    : (profile?.content.defaultPlatform ?? "youtube");
  const aspectRatio = (ASPECT_RATIOS as readonly string[]).includes(input.aspectRatio ?? "")
    ? (input.aspectRatio as BlueprintFormat["aspectRatio"])
    : (profile?.content.aspectRatio ?? "16:9");
  const rawDuration =
    typeof input.durationSeconds === "number" && Number.isFinite(input.durationSeconds)
      ? input.durationSeconds
      : (profile?.content.defaultDurationSeconds ?? 60);
  const durationSeconds = Math.max(10, Math.min(600, Math.round(rawDuration)));
  const dims = DIMENSIONS[aspectRatio] ?? DIMENSIONS["16:9"]!;
  return {
    platform,
    aspectRatio,
    durationSeconds,
    width: dims.width,
    height: dims.height,
    fps: PLATFORM_PRESETS[platform]?.fps ?? 30,
  };
}

function profileSummary(profile: Awaited<ReturnType<typeof resolveChannelProfileForRun>>): string {
  if (!profile) return "No channel profile selected. Use a clear, broadly accessible style.";
  const c = profile.content;
  return [
    `Channel: ${profile.name} (version ${profile.version})`,
    c.identity && `Identity: ${c.identity}`,
    c.audience && `Audience: ${c.audience}`,
    c.tone && `Tone: ${c.tone}`,
    `Language: ${c.language}`,
    c.visualStyle.palette.length && `Palette: ${c.visualStyle.palette.join(", ")}`,
    c.visualStyle.motion && `Motion: ${c.visualStyle.motion}`,
    c.visualStyle.notes && `Visual notes: ${c.visualStyle.notes}`,
    `Narration enabled: ${c.narration.enabled ? "yes" : "no"}; pace: ${c.narration.pace}`,
    c.rules.length && `Rules:\n- ${c.rules.join("\n- ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const BLUEPRINT_SYSTEM_PROMPT = `You are the AI Director and capability planner of Imagineer Labs.
You analyse a creative intent and decide what production it actually requires, then select real capabilities from the live catalogue and return an executable production blueprint decision.
You reason about production requirements (format, visual treatment, motion, narration/dialogue, research, character needs, diagram needs, workflow) — never keyword matching.
Only capabilities marked AVAILABLE may be selected. You must still identify genuine gaps: when the intent needs something the catalogue marks UNAVAILABLE, include its catalogue id in requestedCapabilities so the planner can report the gap and substitute available alternatives.
Never claim an unavailable capability is available. Return ONLY one JSON object matching the requested shape, with no prose or markdown fences.`;

function buildBlueprintPrompt(input: {
  intent: string;
  format: BlueprintFormat;
  profileText: string;
  catalogue: CapabilityCatalogue;
}): string {
  return [
    "Plan the capability blueprint for this production intent. The intent is a user request describing the video they want; the format below is the target delivery format.",
    "",
    "INTENT",
    input.intent,
    "",
    "TARGET FORMAT",
    `Platform: ${input.format.platform}; aspect ratio: ${input.format.aspectRatio}; ${input.format.width}x${input.format.height} @ ${input.format.fps}fps; target duration: ${input.format.durationSeconds}s`,
    "",
    "CHANNEL PROFILE",
    input.profileText,
    "",
    "LIVE CAPABILITY CATALOGUE (id — type — name — purpose — availability; hosting; licensing; pricing; alternatives)",
    cataloguePrompt(input.catalogue),
    "",
    "HOW TO DECIDE",
    "1. Determine what the intent really needs: video treatment (2D motion, cinematic stills, character stills, diagram-first, voiceover-led, ...), motion, narration or dialogue, imagery, diagrams, research, music, visual analysis, character animation, 3D, and the workflow.",
    "2. Select the tools/engines this production genuinely needs, using ONLY ids from the catalogue. Core tools text.generate, composition.assemble, video.render, qa.verify, delivery.package and the workflow are added automatically — include them if helpful but do not invent ids.",
    "   IMPORTANT: optional tools are NOT automatic. You MUST explicitly list every optional available tool the production will actually use in requestedCapabilities. If the production has a voiceover or dialogue you MUST request audio.narration. If it shows scene stills/visuals you MUST request image.generate. If it needs 2D animation/motion you MUST request motion.2d. If it is diagram-led you must request diagram.builder. Do not omit them assuming they are defaults — an omitted optional tool will not run.",
    "3. Optional available tools you can select:",
    "   - image.generate: generated scene stills via Visual Asset Studio.",
    "   - audio.narration: voiceover or dialogue via the Voice Engine.",
    "   - motion.2d: native 2D motion presets (animated entrances/kinetic text) applied by the editing stage; use for animated 2D explainers and as the native alternative to AI video/3D.",
    "   - diagram.builder: native diagram layouts (boxes, labels, connectors) built from storyboard diagram steps; use for diagram-led educational content. When the content is diagram-led, prefer diagram.builder and normally omit image.generate.",
    "   - asset.discover: reuse ready workspace assets. Select it ONLY when the intent explicitly calls for existing workspace assets (e.g. recurring brand/character references from the asset library); do not select it otherwise.",
    "   - huashu.motion: Huashu Art Motion scene clips (explainer grammars: kinetic typography, whiteboard, 3b1b-style, finance charts) rendered by the isolated browser renderer. Select for kinetic/data/whiteboard animated explainers.",
    "   - papercraft.scene: pop-up papercraft diorama scene clips (Papercraft 2D kit) rendered by the browser renderer. Select for paper, cut-paper, pop-up book or handmade diorama looks.",
    "   - lineart.animation: ink-on-paper line-art scene clips with a walking character and day/night palette (Line Art Animation kit) rendered by the browser renderer. Select for line art, ink, doodle or hand-drawn illustration styles.",
    "   - hyperframes.render: HTML/CSS/GSAP motion compositions rendered to MP4 by the official HyperFrames CLI in the browser renderer. Select for custom HTML motion graphics, title sequences or web-native kinetic compositions.",
    "   - explainer.video: Explainer Video style library scene clips (132 deterministic Three.js/Canvas/WebGL templates across 8 editorial categories). Select for data, science, map, finance, documentary, product-launch, course or Shorts explainers and when the user asks for a Vox/Kurzgesagt-style editorial look. Optional `explainerStyle` picks an exact template; otherwise a style is chosen deterministically.",
    "   - rigby2d.animate: Rigby2D 2D skeletal character animation (rig, keyframe, validate, export sprite sheets / skeleton+atlas / Defold). Select for character-driven 2D animation, rigged presenters/mascots, lip-sync or sprite-sheet deliverables. It runs as an auxiliary animation stage after delivery and persists artifacts; it does not replace the AI Director or the chosen scene engines.",
    "   - browser.studio: AI Browser Studio scene clips: an AI agent creates and visually inspects a self-contained HTML/CSS/JS/SVG/Canvas/React/GSAP/Three.js animation per assigned scene, repairs defects and renders validated clips. Select for browser-native animation, stick-figure/2D character explainers, kinetic typography, animated infographics, hand-drawn/whiteboard, 2.5D/Three.js or cinematic web scenes, or when the user asks to use the Browser Studio.",
    "   - hermes.execute: optional autonomous agent backend (Hermes Agent, MIT) that executes multi-step coding, research, creative-production and automation tasks with tools, skills, memory, subagents and MCP in an isolated worker. Select ONLY when the intent genuinely benefits from an autonomous coding/research/automation task beyond the core production pipeline (e.g. building a custom tool/prototype, a deep research report, or an automation script). It runs as an auxiliary stage after delivery and persists its artifacts; it does NOT replace the AI Director or the chosen scene engines.",
    "   - cli-anything.execute: structured CLI-Anything application automation (Blender harness installed): creates a small 3D scene and headless preview render through the Blender CLI harness in an isolated workspace. Select when the intent calls for deterministic Blender CLI scene/batch operations or the user asks to use CLI-Anything. Prefer the browser scene engines for browser-native animation and Baku for deeper Blender production.",
    "   - baku.render: Baku headless Blender 5.3 3D production (external GPL tool; only Linux x86_64 / macOS Apple Silicon / Windows x64). Select for advanced Blender scene creation, preview renders and .blend output when the catalogue marks it AVAILABLE; it does not replace Cinematic Studio or Three.js. On unsupported workers it stays UNAVAILABLE — report the gap and do not claim it runs.",
    "   MULTIPLE SCENE ENGINES: You may select more than one browser scene engine for a mixed production. The stage plan splits the storyboard scenes across the selected engines; if image.generate is also selected and there is room, one scene is reserved for a generated still. Use scene_production stages; the resolver wires them automatically.",
    '4. UNAVAILABLE CAPABILITY REVIEW (REQUIRED): For EVERY catalogue entry marked UNAVAILABLE (tools, skills and workflows), decide whether this intent genuinely needs it. Return one item per unavailable entry in `unavailableAssessment`: {"entryId": "<id>", "needed": true|false, "role": "what it would do", "reason": "why the intent does or does not need it"}. Set needed=true only when the intent genuinely requires that capability — those become missing requirements with alternatives in the blueprint. Do not mark nice-to-haves as needed; do not mark needed=false for something the intent clearly calls for (e.g. 3D/browser scenes for a cinematic 3D documentary, character animation for a character-driven story (prefer selecting rigby2d.animate when available), web research for a documentary/review, music/score when a score is requested, auto diagram generation for diagram-heavy content with automatic diagrams, AI video clips when film/motion clips are requested, or an unavailable workflow whose templates the intent calls for). The available workflow is workflow.native-production; use it in workflowId.',
    "   You may also list needed gaps in requestedCapabilities; the planner deduplicates them.",
    "5. Skills: choose 0–3 available skills (ids like 'skill:<uuid>') from the Skill Library that genuinely guide this production (hook / framework / template / technique). You may also request an unavailable skill to flag the evaluation gap, but it will not be selected.",
    "6. Models: choose one model entry per needed role, from the available model entries in the catalogue (their ids start with 'model:'):",
    "   - role 'planning' (required): the text model for AI Director planning/script.",
    "   - role 'image': only when image.generate is selected.",
    "   - role 'voice': only when audio.narration is selected.",
    "   Pick the entry that best fits the intent (long-form/serious vs fast/light).",
    "7. creativeDirection: set visualMode (short phrase, e.g. 'animated-2d', 'cinematic-stills', 'character-stills', 'diagram-first', 'voiceover-led'), motionProfile ('minimal'|'kinetic'|'cinematic'), layout ('hero'|'diagram'), narrationMode ('voiceover'|'dialogue'), styleNotes.",
    "   Direction consistency: if you select motion.2d, set motionProfile to 'kinetic' or 'cinematic' (not 'minimal'); use 'minimal' only when no 2D motion is needed. Use layout 'diagram' (with diagram.builder, normally without image.generate) for diagram-led content; otherwise 'hero' (with image.generate stills). narrationMode must match the narration you requested: voiceover/dialogue requires audio.narration.",
    "8. sceneCount: estimate 2–20 scenes that fit the duration.",
    "9. title (<= 120 chars), summary (<= 500 chars), assumptions, notes.",
    "",
    "RETURN JSON",
    `{
  "title": "short blueprint title",
  "summary": "one or two sentence production summary",
  "requestedCapabilities": [
    {"id": "<catalogue id>", "role": "what it does in this production", "reason": "why this intent needs it", "priority": "required|preferred"}
  ],
  "skillIds": ["skill:<uuid>"],
  "models": [
    {"role": "planning", "entryId": "model:<provider>:<model>"},
    {"role": "image", "entryId": "model:<provider>:<model>"},
    {"role": "voice", "entryId": "model:<provider>:<model>"}
  ],
  "workflowId": "workflow.native-production",
  "sceneCount": 6,
  "creativeDirection": {
    "visualMode": "short phrase",
    "motionProfile": "minimal|kinetic|cinematic",
    "layout": "hero|diagram",
    "narrationMode": "voiceover|dialogue",
    "styleNotes": "how it should feel"
  },
  "unavailableAssessment": [
    {"entryId": "<every unavailable catalogue id>", "needed": true, "role": "what it would do", "reason": "why the intent needs it (or needed=false and why not)"}
  ],
  "assumptions": ["assumption 1"],
  "notes": ["optional note"]
}`,
  ].join("\n");
}

function normalizeDecision(
  decision: DirectorBlueprintDecision,
  catalogue: CapabilityCatalogue,
): DirectorBlueprintDecision {
  const byId = catalogue.byId;
  const normalize = (id: string): string => {
    if (byId.has(id)) return id;
    const withSkill = `skill:${id}`;
    if (byId.has(withSkill)) return withSkill;
    const withModel = `model:${id}`;
    if (byId.has(withModel)) return withModel;
    return id;
  };
  return {
    ...decision,
    requestedCapabilities: decision.requestedCapabilities.map((request) => ({
      ...request,
      id: normalize(request.id),
      role: request.role.slice(0, 200),
      reason: request.reason.slice(0, 400),
    })),
    skillIds: [...new Set(decision.skillIds.map(normalize))],
    models: decision.models.map((model) => ({ ...model, entryId: normalize(model.entryId) })),
    unavailableAssessment: decision.unavailableAssessment.map((item) => ({
      ...item,
      entryId: normalize(item.entryId),
    })),
    workflowId: normalize(decision.workflowId || "workflow.native-production"),
  };
}

function toRecord(row: BlueprintRow): ProductionBlueprintRecord {
  const blueprint = productionBlueprintSchema.parse(row.blueprint);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    intent: row.intent,
    format: blueprintFormatSchema.parse(row.format),
    blueprint,
    status: row.status as BlueprintStatus,
    productionRunId: row.production_run_id,
    channelProfileId: row.channel_profile_id,
    channelProfileVersion: row.channel_profile_version,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * AI Director intent analysis → validated capability blueprint persisted as a
 * plan. The live catalogue is loaded here; the pure resolver enforces every
 * availability/alternative/model/cost invariant.
 */
export async function planBlueprint(
  db: DB,
  input: PlanBlueprintInput,
): Promise<{ record: ProductionBlueprintRecord; catalogue: CapabilityCatalogue }> {
  const intent = input.intent.trim();
  if (intent.length < 3 || intent.length > 3000) {
    throw new CapabilityError(
      "Describe the creative intent in 3–3000 characters.",
      false,
      "invalid_intent",
    );
  }
  const profile = await resolveChannelProfileForRun(
    db,
    input.workspaceId,
    input.channelProfileId ?? null,
  );
  const format = resolveFormat(input, profile);
  const catalogue = await loadCapabilityCatalogue(db, input.workspaceId);
  const prompt = buildBlueprintPrompt({
    intent,
    format,
    profileText: profileSummary(profile),
    catalogue,
  });
  const { value, usage } = await completeStructured(db, input.workspaceId, {
    task: "blueprint.plan",
    system: BLUEPRINT_SYSTEM_PROMPT,
    prompt,
    schema: directorBlueprintDecisionSchema,
    temperature: 0.4,
    maxTokens: 2600,
  });
  const decision = normalizeDecision(value, catalogue);
  let blueprint: ProductionBlueprint;
  try {
    blueprint = resolveBlueprint({
      intent,
      format,
      decision,
      catalogue: catalogue.entries,
      director: {
        model: usage.model,
        llm: usage.llmLabel,
        usage: usage.usage,
        costUsd: usage.costUsd,
        notes: decision.notes,
      },
    });
  } catch (error) {
    if (error instanceof BlueprintResolutionError) {
      throw new CapabilityError(error.message, false, "blueprint_resolution_failed");
    }
    throw error;
  }
  const errors = validateBlueprint(blueprint);
  if (errors.length > 0) {
    throw new CapabilityError(
      `The capability blueprint failed validation: ${errors.join(" ")}`,
      false,
      "blueprint_invalid",
    );
  }
  const { data, error } = await db
    .from("production_blueprints")
    .insert({
      workspace_id: input.workspaceId,
      channel_profile_id: profile?.id ?? null,
      channel_profile_version: profile?.version ?? null,
      intent,
      title: blueprint.title.slice(0, 200),
      format: blueprint.format as unknown as Json,
      blueprint: blueprint as unknown as Json,
      status: "planned",
      created_by: input.userId,
    })
    .select("*")
    .single();
  if (error || !data) {
    throw new CapabilityError(
      `Could not save the capability blueprint: ${error?.message ?? "unknown error"}`,
      true,
      "blueprint_save_failed",
    );
  }
  return { record: toRecord(data), catalogue };
}

export async function listBlueprints(
  db: DB,
  workspaceId: string,
  limit = 30,
): Promise<ProductionBlueprintRecord[]> {
  const { data, error } = await db
    .from("production_blueprints")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    throw new CapabilityError(
      `Could not load blueprints: ${error.message}`,
      true,
      "blueprint_list_failed",
    );
  }
  return (data ?? []).map(toRecord);
}

export async function getBlueprintRecord(
  db: DB,
  workspaceId: string,
  blueprintId: string,
): Promise<ProductionBlueprintRecord | null> {
  const { data, error } = await db
    .from("production_blueprints")
    .select("*")
    .eq("id", blueprintId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) {
    throw new CapabilityError(
      `Could not load the blueprint: ${error.message}`,
      true,
      "blueprint_load_failed",
    );
  }
  return data ? toRecord(data) : null;
}

export async function markBlueprintUsed(
  db: DB,
  workspaceId: string,
  blueprintId: string,
  productionRunId: string,
): Promise<void> {
  const { error } = await db
    .from("production_blueprints")
    .update({ status: "used", production_run_id: productionRunId })
    .eq("id", blueprintId)
    .eq("workspace_id", workspaceId);
  if (error) {
    throw new CapabilityError(
      `Could not mark the blueprint as used: ${error.message}`,
      true,
      "blueprint_update_failed",
    );
  }
}

/** Human sign-off before a blueprint can be used to create a production. */
export async function approveBlueprint(
  db: DB,
  workspaceId: string,
  blueprintId: string,
): Promise<ProductionBlueprintRecord> {
  const { data, error } = await db
    .from("production_blueprints")
    .update({ status: "approved" })
    .eq("id", blueprintId)
    .eq("workspace_id", workspaceId)
    .eq("status", "planned")
    .select("*")
    .maybeSingle();
  if (error) {
    throw new CapabilityError(
      `Could not approve the blueprint: ${error.message}`,
      true,
      "blueprint_approve_failed",
    );
  }
  if (data) return toRecord(data);
  const current = await getBlueprintRecord(db, workspaceId, blueprintId);
  if (!current) {
    throw new CapabilityError(
      "The capability blueprint was not found.",
      false,
      "blueprint_not_found",
    );
  }
  if (current.status === "approved" || current.status === "used") return current;
  throw new CapabilityError(
    current.status === "archived"
      ? "An archived blueprint cannot be approved; re-plan it first."
      : "The blueprint could not be approved in its current state.",
    false,
    "blueprint_not_approvable",
  );
}

export async function archiveBlueprint(
  db: DB,
  workspaceId: string,
  blueprintId: string,
): Promise<void> {
  const { error } = await db
    .from("production_blueprints")
    .update({ status: "archived" })
    .eq("id", blueprintId)
    .eq("workspace_id", workspaceId);
  if (error) {
    throw new CapabilityError(
      `Could not archive the blueprint: ${error.message}`,
      true,
      "blueprint_update_failed",
    );
  }
}

export type { CapabilityCatalogue };
