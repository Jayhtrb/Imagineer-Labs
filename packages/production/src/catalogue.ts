import { ASPECT_RATIOS, PLATFORM_IDS } from "@imagineer/director";
import { z } from "zod";
import {
  productionModelFallbackSchema,
  stagePlanSchema,
  usageRecordSchema,
  validateStageGraph,
} from "./schema";
import { SCENE_ENGINE_IDS } from "./scene-engines";

/**
 * Unified capability catalogue contracts (P1). The catalogue merges every
 * capability surface the platform actually has — internal engines/tools,
 * Skill Library skills, API Hub models, MCP integrations and reusable
 * workflows — with the metadata the AI Director needs for intent analysis.
 *
 * Availability is always a live observation supplied by the runtime; the
 * catalogue never promotes an unavailable or unapproved capability.
 */

export const CATALOGUE_ENTRY_TYPES = [
  "engine",
  "tool",
  "skill",
  "model",
  "integration",
  "workflow",
] as const;
export type CatalogueEntryType = (typeof CATALOGUE_ENTRY_TYPES)[number];

export const cataloguePricingSchema = z.object({
  status: z.enum(["free", "configured", "unpriced", "unknown"]),
  unit: z.enum(["tokens", "images", "characters", "seconds", "requests"]).nullable().default(null),
  inputPerMillionUsd: z.number().min(0).nullable().default(null),
  outputPerMillionUsd: z.number().min(0).nullable().default(null),
  notes: z.string().max(400).default(""),
});
export type CataloguePricing = z.infer<typeof cataloguePricingSchema>;

export const catalogueLicensingSchema = z.object({
  license: z.string().max(200),
  notes: z.string().max(500).default(""),
  requiresReview: z.boolean().default(false),
});

export const catalogueHostingSchema = z.object({
  requirement: z.enum([
    "in-repo",
    "provider-api",
    "render-worker",
    "browser-worker",
    "external-mcp",
    "prompt-only",
    "workspace",
  ]),
  notes: z.string().max(500).default(""),
});

export const catalogueAvailabilitySchema = z.object({
  available: z.boolean(),
  reason: z.string().max(500).default(""),
  providers: z.array(z.string().max(80)).max(20).default([]),
  source: z.enum(["runtime", "evaluation", "static"]).default("static"),
});

export const cataloguePortSchema = z.object({
  name: z.string().max(80),
  type: z.string().max(60),
  required: z.boolean().default(false),
  description: z.string().max(300).default(""),
});

export const catalogueEntrySchema = z.object({
  id: z.string().min(2).max(180),
  type: z.enum(CATALOGUE_ENTRY_TYPES),
  kind: z.string().max(40).default(""),
  name: z.string().min(1).max(160),
  /** One-line purpose the Director reasons about. */
  purpose: z.string().max(600),
  description: z.string().max(1200).default(""),
  inputs: z.array(cataloguePortSchema).max(16).default([]),
  outputs: z.array(cataloguePortSchema).max(16).default([]),
  /** Capability ids that must also be selected for this one to work. */
  dependencies: z.array(z.string().max(180)).max(16).default([]),
  compatibility: z.array(z.string().max(240)).max(12).default([]),
  availability: catalogueAvailabilitySchema,
  licensing: catalogueLicensingSchema,
  hosting: catalogueHostingSchema,
  pricing: cataloguePricingSchema,
  /** Catalogue ids that can substitute when this entry is unavailable. */
  alternatives: z.array(z.string().max(180)).max(12).default([]),
  /** Extra non-executable metadata (provider/model/connection/skill/...). */
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type CatalogueEntry = z.infer<typeof catalogueEntrySchema>;

// ─── Blueprint contracts ───────────────────────────────────────────────────

export const BLUEPRINT_MODEL_ROLES = ["planning", "image", "voice"] as const;
export type BlueprintModelRole = (typeof BLUEPRINT_MODEL_ROLES)[number];

export const blueprintFormatSchema = z.object({
  platform: z.enum(PLATFORM_IDS),
  aspectRatio: z.enum(ASPECT_RATIOS),
  durationSeconds: z.number().int().min(10).max(600),
  width: z.number().int().min(16).max(7680),
  height: z.number().int().min(16).max(7680),
  fps: z.number().int().min(1).max(60),
});
export type BlueprintFormat = z.infer<typeof blueprintFormatSchema>;

export const blueprintSelectionSchema = z.object({
  entryId: z.string().min(2).max(180),
  name: z.string().min(1).max(160),
  type: z.enum(CATALOGUE_ENTRY_TYPES),
  kind: z.string().max(40).default(""),
  /** What this capability does in this production. */
  role: z.string().min(1).max(240),
  reason: z.string().max(600).default(""),
  source: z.enum(["core", "requested", "dependency", "alternative"]),
  availability: catalogueAvailabilitySchema,
  licensing: catalogueLicensingSchema,
  hosting: catalogueHostingSchema,
  pricing: cataloguePricingSchema,
});
export type BlueprintSelection = z.infer<typeof blueprintSelectionSchema>;

export const blueprintAlternativeSchema = z.object({
  entryId: z.string().min(2).max(180),
  name: z.string().max(160),
  type: z.enum(CATALOGUE_ENTRY_TYPES),
  available: z.boolean(),
  reason: z.string().max(500).default(""),
  selected: z.boolean().default(false),
});

export const blueprintMissingSchema = z.object({
  entryId: z.string().min(2).max(180),
  name: z.string().max(160),
  type: z.enum(CATALOGUE_ENTRY_TYPES),
  role: z.string().max(200).default(""),
  /** Why the intent needs it. */
  reason: z.string().max(600).default(""),
  unavailableReason: z.string().max(600).default(""),
  alternatives: z.array(blueprintAlternativeSchema).max(12).default([]),
});
export type BlueprintMissingRequirement = z.infer<typeof blueprintMissingSchema>;

export const blueprintModelBindingSchema = z.object({
  role: z.enum(BLUEPRINT_MODEL_ROLES),
  entryId: z.string().min(2).max(180),
  provider: z.string().max(80),
  model: z.string().max(200),
  connectionId: z.string().max(120).nullable().default(null),
  /** False for mock/test providers; production blueprints only bind production-grade models. */
  productionGrade: z.boolean().default(true),
  available: z.boolean(),
  reason: z.string().max(500).default(""),
});
export type BlueprintModelBinding = z.infer<typeof blueprintModelBindingSchema>;

export const blueprintCostLineSchema = z.object({
  role: z.string().max(40),
  entryId: z.string().max(180).default(""),
  provider: z.string().max(80).nullable().default(null),
  model: z.string().max(200).nullable().default(null),
  unit: z.enum(["tokens", "images", "characters", "seconds", "requests"]).nullable().default(null),
  quantity: z.number().min(0).nullable().default(null),
  quantityBasis: z.string().max(300).default(""),
  status: z.enum(["estimated", "free", "unpriced", "unknown"]),
  estimatedUsd: z.number().min(0).nullable().default(null),
  notes: z.string().max(400).default(""),
});
export type BlueprintCostLine = z.infer<typeof blueprintCostLineSchema>;

export const blueprintCostEstimateSchema = z.object({
  currency: z.literal("USD"),
  totalUsd: z.number().min(0).nullable(),
  knownSubtotalUsd: z.number().min(0),
  unpricedCount: z.number().int().min(0),
  fullyPriced: z.boolean(),
  lines: z.array(blueprintCostLineSchema).max(12),
  assumptions: z.array(z.string().max(300)).max(12).default([]),
});
export type BlueprintCostEstimate = z.infer<typeof blueprintCostEstimateSchema>;

export const blueprintCreativeDirectionSchema = z.object({
  visualMode: z.string().max(80).default("illustrated"),
  motionProfile: z.enum(["minimal", "kinetic", "cinematic"]).default("minimal"),
  layout: z.enum(["hero", "diagram"]).default("hero"),
  narrationMode: z.enum(["voiceover", "dialogue"]).default("voiceover"),
  styleNotes: z.string().max(600).default(""),
});
export type BlueprintCreativeDirection = z.infer<typeof blueprintCreativeDirectionSchema>;

export const productionBlueprintSchema = z.object({
  schemaVersion: z.literal(1),
  title: z.string().min(1).max(200),
  summary: z.string().max(1200).default(""),
  intent: z.string().min(3).max(3000),
  format: blueprintFormatSchema,
  workflow: z.object({
    entryId: z.string().min(2).max(180),
    name: z.string().max(160),
  }),
  /** Dependency-ordered execution plan using the P0 stage vocabulary. */
  stagePlan: z.array(stagePlanSchema).min(2).max(24),
  capabilities: z.array(blueprintSelectionSchema).min(1).max(40),
  models: z.array(blueprintModelBindingSchema).max(8).default([]),
  /** Compatible provider/model fallbacks per binding role (from the blueprint). */
  fallbacks: z.array(productionModelFallbackSchema).max(3).default([]),
  missingRequirements: z.array(blueprintMissingSchema).max(20).default([]),
  creativeDirection: blueprintCreativeDirectionSchema,
  estimatedCost: blueprintCostEstimateSchema,
  assumptions: z.array(z.string().max(300)).max(16).default([]),
  /** Requests the Director made for ids that are not in the catalogue. */
  unsupportedRequests: z
    .array(z.object({ entryId: z.string().max(180), role: z.string().max(200).default("") }))
    .max(12)
    .default([]),
  director: z.object({
    mode: z.literal("ai"),
    model: z.string().max(200).nullable().default(null),
    llm: z.string().max(300).nullable().default(null),
    usage: z.array(usageRecordSchema).max(20).default([]),
    costUsd: z.number().min(0).nullable().default(null),
    notes: z.array(z.string().max(500)).max(20).default([]),
  }),
  notes: z.array(z.string().max(500)).max(16).default([]),
});
export type ProductionBlueprint = z.infer<typeof productionBlueprintSchema>;

export const BLUEPRINT_STATUSES = ["planned", "approved", "used", "archived"] as const;
export type BlueprintStatus = (typeof BLUEPRINT_STATUSES)[number];

export interface ProductionBlueprintRecord {
  id: string;
  workspaceId: string;
  intent: string;
  format: BlueprintFormat;
  blueprint: ProductionBlueprint;
  status: BlueprintStatus;
  productionRunId: string | null;
  channelProfileId: string | null;
  channelProfileVersion: number | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Structural validation that must always hold for an executable blueprint:
 * nothing unavailable is selected, every stage maps to a selected available
 * tool/engine, required model bindings exist, missing requirements are not
 * selected and their selected alternatives are, dependency graph is acyclic,
 * and the cost total is consistent with the lines (no hidden estimates).
 */
export function validateBlueprint(blueprint: ProductionBlueprint): string[] {
  const errors: string[] = [];
  errors.push(...validateStageGraph(blueprint.stagePlan));

  const selected = new Map<string, BlueprintSelection>();
  for (const selection of blueprint.capabilities) {
    if (selected.has(selection.entryId)) {
      errors.push(`Selected capability "${selection.entryId}" appears more than once.`);
    }
    selected.set(selection.entryId, selection);
    if (!selection.availability.available) {
      errors.push(`Selected capability "${selection.entryId}" is marked unavailable.`);
    }
  }

  const workflow = selected.get(blueprint.workflow.entryId);
  if (!workflow) {
    errors.push(`Workflow "${blueprint.workflow.entryId}" is not among the selected capabilities.`);
  } else if (workflow.type !== "workflow") {
    errors.push(`Workflow "${blueprint.workflow.entryId}" is not a workflow entry.`);
  } else if (!workflow.availability.available) {
    errors.push(`Workflow "${blueprint.workflow.entryId}" is unavailable.`);
  }

  const stageCapabilities = new Set<string>();
  for (const stage of blueprint.stagePlan) {
    if (!stage.capability) {
      errors.push(`Stage "${stage.key}" has no capability.`);
      continue;
    }
    stageCapabilities.add(stage.capability);
    const selection = selected.get(stage.capability);
    if (!selection) {
      errors.push(
        `Stage "${stage.key}" uses capability "${stage.capability}" that is not selected.`,
      );
    } else if (selection.type !== "tool" && selection.type !== "engine") {
      errors.push(
        `Stage "${stage.key}" capability "${stage.capability}" is not an executable tool/engine.`,
      );
    } else if (!selection.availability.available) {
      errors.push(`Stage "${stage.key}" capability "${stage.capability}" is unavailable.`);
    }
  }
  if (
    blueprint.stagePlan.length > 0 &&
    !blueprint.stagePlan.some((stage) => stage.type === "delivery")
  ) {
    errors.push("The stage plan must end with a delivery stage.");
  }

  const stageByType = new Map(blueprint.stagePlan.map((stage) => [stage.type, stage]));
  if (
    selected.has("image.generate") &&
    stageByType.get("assets")?.capability !== "image.generate"
  ) {
    errors.push("image.generate is selected but the plan has no assets stage using it.");
  }
  if (
    selected.has("audio.narration") &&
    stageByType.get("narration")?.capability !== "audio.narration"
  ) {
    errors.push("audio.narration is selected but the plan has no narration stage using it.");
  }
  if (stageByType.has("assets") && !selected.has("image.generate")) {
    errors.push("The plan has an assets stage but image.generate is not selected.");
  }
  if (stageByType.has("narration") && !selected.has("audio.narration")) {
    errors.push("The plan has a narration stage but audio.narration is not selected.");
  }
  const sceneStageCapabilities = blueprint.stagePlan
    .filter((stage) => stage.type === "scene_production")
    .map((stage) => stage.capability)
    .filter((capability): capability is string => Boolean(capability));
  for (const engineId of SCENE_ENGINE_IDS) {
    if (!selected.has(engineId)) continue;
    if (!sceneStageCapabilities.includes(engineId)) {
      errors.push(
        `Scene engine "${engineId}" is selected but no scene_production stage uses it.`,
      );
    }
  }
  for (const capabilityId of sceneStageCapabilities) {
    if (!(SCENE_ENGINE_IDS as readonly string[]).includes(capabilityId)) {
      errors.push(
        `scene_production stage capability "${capabilityId}" is not a Wave 1 browser scene engine.`,
      );
    }
  }

  const roles = new Set<string>();
  for (const binding of blueprint.models) {
    if (roles.has(binding.role)) {
      errors.push(`Duplicate model binding for role "${binding.role}".`);
    }
    roles.add(binding.role);
    const selection = selected.get(binding.entryId);
    if (!selection) {
      errors.push(`Model binding "${binding.entryId}" for role "${binding.role}" is not selected.`);
    } else if (selection.type !== "model") {
      errors.push(`Model binding "${binding.entryId}" is not a model entry.`);
    }
    if (!binding.available) {
      errors.push(`Model binding "${binding.entryId}" for role "${binding.role}" is unavailable.`);
    }
  }
  if (selected.has("text.generate") && !roles.has("planning")) {
    errors.push("text.generate is selected but no planning model is bound.");
  }
  if (selected.has("image.generate") && !roles.has("image")) {
    errors.push("image.generate is selected but no image model is bound.");
  }
  if (selected.has("audio.narration") && !roles.has("voice")) {
    errors.push("audio.narration is selected but no voice model is bound.");
  }

  for (const missing of blueprint.missingRequirements) {
    if (selected.has(missing.entryId)) {
      errors.push(`Missing requirement "${missing.entryId}" is also selected.`);
    }
    for (const alternative of missing.alternatives) {
      if (alternative.selected && !selected.has(alternative.entryId)) {
        errors.push(
          `Alternative "${alternative.entryId}" for "${missing.entryId}" is marked selected but is missing from the selection.`,
        );
      }
    }
  }

  const cost = blueprint.estimatedCost;
  const unpriced = cost.lines.filter((line) => line.estimatedUsd === null).length;
  if (cost.unpricedCount !== unpriced) {
    errors.push("Cost unpricedCount does not match the cost lines.");
  }
  if (unpriced > 0 && cost.totalUsd !== null) {
    errors.push("Cost total must be null when any line is unpriced.");
  }
  if (unpriced === 0) {
    const sum =
      Math.round(cost.lines.reduce((total, line) => total + (line.estimatedUsd ?? 0), 0) * 1e6) /
      1e6;
    if (cost.totalUsd === null || Math.abs(cost.totalUsd - sum) > 1e-6) {
      errors.push("Cost total does not equal the sum of the line estimates.");
    }
  }
  if (cost.fullyPriced !== (unpriced === 0)) {
    errors.push("Cost fullyPriced flag is inconsistent with the lines.");
  }

  return errors;
}

export interface BlueprintCostInput {
  sceneCount: number;
  durationSeconds: number;
  hasImages: boolean;
  hasNarration: boolean;
  bindings: Array<{
    role: BlueprintModelRole;
    entryId: string;
    provider: string;
    model: string;
    pricing: CataloguePricing;
  }>;
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Deterministic cost estimate for a blueprint. Quantities come from disclosed
 * heuristics (scene count, narration length), and dollar amounts are computed
 * ONLY from pricing configured on the selected model entries. Any line without
 * a configured price makes the total `null`. No unit price is ever invented.
 */
export function estimateBlueprintCost(input: BlueprintCostInput): BlueprintCostEstimate {
  const lines: BlueprintCostLine[] = [];
  const byRole = new Map(input.bindings.map((binding) => [binding.role, binding]));
  const sceneCount = Math.max(1, input.sceneCount);
  const duration = Math.max(1, input.durationSeconds);

  const planning = byRole.get("planning");
  if (planning) {
    const quantityIn = 1500 + 250 * sceneCount;
    const quantityOut = 900 + 250 * sceneCount;
    const configured =
      planning.pricing.status === "configured" &&
      planning.pricing.unit === "tokens" &&
      planning.pricing.inputPerMillionUsd != null &&
      planning.pricing.outputPerMillionUsd != null;
    const usd = configured
      ? round6(
          (quantityIn * (planning.pricing.inputPerMillionUsd ?? 0) +
            quantityOut * (planning.pricing.outputPerMillionUsd ?? 0)) /
            1_000_000,
        )
      : null;
    lines.push({
      role: "planning",
      entryId: planning.entryId,
      provider: planning.provider,
      model: planning.model,
      unit: "tokens",
      quantity: quantityIn + quantityOut,
      quantityBasis:
        "Planning + script token budget heuristic: 1,500 + 250×scenes input and 900 + 250×scenes output tokens.",
      status: configured ? "estimated" : "unpriced",
      estimatedUsd: usd,
      notes: configured
        ? "Computed from the configured api_model_pricing tokens rates."
        : "No token price is configured for this model; the API Hub records usage unpriced.",
    });
  }

  if (input.hasImages) {
    const image = byRole.get("image");
    if (image) {
      const images = sceneCount;
      lines.push({
        role: "image",
        entryId: image.entryId,
        provider: image.provider,
        model: image.model,
        unit: "images",
        quantity: images,
        quantityBasis:
          "One generated image per scene (heuristic; actual count is decided at planning time).",
        status: "unpriced",
        estimatedUsd: null,
        notes: "Per-image pricing is not modelled in api_model_pricing; costs are unpriced.",
      });
    } else {
      lines.push({
        role: "image",
        entryId: "",
        provider: null,
        model: null,
        unit: "images",
        quantity: sceneCount,
        quantityBasis: "One generated image per scene.",
        status: "unknown",
        estimatedUsd: null,
        notes: "No image model is bound.",
      });
    }
  }

  if (input.hasNarration) {
    const voice = byRole.get("voice");
    const characters = Math.round(duration * 2.5 * 5.5);
    if (voice) {
      const configured =
        voice.pricing.status === "configured" &&
        voice.pricing.unit === "characters" &&
        voice.pricing.inputPerMillionUsd != null;
      const usd = configured
        ? round6((characters * (voice.pricing.inputPerMillionUsd ?? 0)) / 1_000_000)
        : null;
      lines.push({
        role: "voice",
        entryId: voice.entryId,
        provider: voice.provider,
        model: voice.model,
        unit: "characters",
        quantity: characters,
        quantityBasis:
          "Estimated narration length: duration × 2.5 words/second × 5.5 characters/word.",
        status: configured ? "estimated" : "unpriced",
        estimatedUsd: usd,
        notes: configured
          ? "Computed from the configured api_model_pricing characters rate."
          : "No character price is configured for this voice model; the API Hub records usage unpriced.",
      });
    } else {
      lines.push({
        role: "voice",
        entryId: "",
        provider: null,
        model: null,
        unit: "characters",
        quantity: characters,
        quantityBasis: "Estimated narration length.",
        status: "unknown",
        estimatedUsd: null,
        notes: "No voice model is bound.",
      });
    }
  }

  const unpricedCount = lines.filter((line) => line.estimatedUsd === null).length;
  const knownSubtotalUsd = round6(
    lines.reduce((total, line) => total + (line.estimatedUsd ?? 0), 0),
  );
  return {
    currency: "USD",
    totalUsd: unpricedCount === 0 ? knownSubtotalUsd : null,
    knownSubtotalUsd,
    unpricedCount,
    fullyPriced: unpricedCount === 0,
    lines,
    assumptions: [
      "Planning/script tokens use a disclosed heuristic (1,500 + 250×scenes input; 900 + 250×scenes output) for one planning call.",
      "Images = one per scene.",
      "Narration characters = duration × 2.5 words/second × 5.5 characters/word.",
      "Dollar amounts use only prices configured in api_model_pricing; unpriced lines keep the total null.",
      "Local engines (brief, script, storyboard, composition, QA, delivery) and the native render worker have no provider charge.",
    ],
  };
}
