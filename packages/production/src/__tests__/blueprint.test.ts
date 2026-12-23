import { describe, expect, it } from "vitest";
import {
  estimateBlueprintCost,
  validateBlueprint,
  type BlueprintCostEstimate,
  type CatalogueEntry,
  type ProductionBlueprint,
} from "../catalogue";

function entry(
  overrides: Partial<CatalogueEntry> & { id: string; type: CatalogueEntry["type"] },
): CatalogueEntry {
  return {
    kind: overrides.type === "model" ? "model" : "text",
    name: overrides.id,
    purpose: `Purpose of ${overrides.id}`,
    description: "",
    inputs: [],
    outputs: [],
    dependencies: [],
    compatibility: [],
    availability: { available: true, reason: "", providers: [], source: "static" },
    licensing: { license: "in-repo", notes: "", requiresReview: false },
    hosting: { requirement: "in-repo", notes: "" },
    pricing: {
      status: "free",
      unit: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      notes: "",
    },
    alternatives: [],
    metadata: {},
    ...overrides,
  };
}

const pricedTokens = {
  status: "configured" as const,
  unit: "tokens" as const,
  inputPerMillionUsd: 1,
  outputPerMillionUsd: 2,
  notes: "",
};
const pricedCharacters = {
  status: "configured" as const,
  unit: "characters" as const,
  inputPerMillionUsd: 3,
  outputPerMillionUsd: null,
  notes: "",
};

function makeBlueprint(overrides: Partial<ProductionBlueprint> = {}): ProductionBlueprint {
  const selections = [
    { id: "workflow.native-production", type: "workflow" as const, role: "Delivery workflow" },
    { id: "brief.compile", type: "engine" as const, role: "Brief" },
    { id: "script.compile", type: "engine" as const, role: "Script" },
    { id: "storyboard.compile", type: "engine" as const, role: "Storyboard" },
    { id: "composition.assemble", type: "engine" as const, role: "Composition" },
    { id: "text.generate", type: "tool" as const, role: "Planning" },
    { id: "audio.narration", type: "tool" as const, role: "Narration" },
    { id: "video.render", type: "tool" as const, role: "Render" },
    { id: "qa.verify", type: "engine" as const, role: "QA" },
    { id: "delivery.package", type: "engine" as const, role: "Delivery" },
    { id: "model:openai:gpt-4o-mini", type: "model" as const, role: "Planning model" },
    { id: "model:elevenlabs:eleven_multilingual_v2", type: "model" as const, role: "Voice model" },
  ];
  const cost = estimateBlueprintCost({
    sceneCount: 5,
    durationSeconds: 60,
    hasImages: false,
    hasNarration: true,
    bindings: [
      {
        role: "planning",
        entryId: "model:openai:gpt-4o-mini",
        provider: "openai",
        model: "gpt-4o-mini",
        pricing: pricedTokens,
      },
      {
        role: "voice",
        entryId: "model:elevenlabs:eleven_multilingual_v2",
        provider: "elevenlabs",
        model: "eleven_multilingual_v2",
        pricing: pricedCharacters,
      },
    ],
  });
  const base: ProductionBlueprint = {
    schemaVersion: 1,
    title: "Test blueprint",
    summary: "Test",
    intent: "A test intent",
    format: {
      platform: "youtube",
      aspectRatio: "16:9",
      durationSeconds: 60,
      width: 1920,
      height: 1080,
      fps: 30,
    },
    workflow: { entryId: "workflow.native-production", name: "Native production" },
    stagePlan: [
      {
        key: "creative_brief",
        type: "creative_brief",
        title: "Brief",
        capability: "brief.compile",
        dependsOn: [],
        required: true,
        maxAttempts: 2,
        input: {},
      },
      {
        key: "script",
        type: "script",
        title: "Script",
        capability: "script.compile",
        dependsOn: ["creative_brief"],
        required: true,
        maxAttempts: 2,
        input: {},
      },
      {
        key: "storyboard",
        type: "storyboard",
        title: "Storyboard",
        capability: "storyboard.compile",
        dependsOn: ["script"],
        required: true,
        maxAttempts: 2,
        input: {},
      },
      {
        key: "editing",
        type: "editing",
        title: "Editing",
        capability: "composition.assemble",
        dependsOn: ["storyboard"],
        required: true,
        maxAttempts: 2,
        input: {},
      },
      {
        key: "narration",
        type: "narration",
        title: "Narration",
        capability: "audio.narration",
        dependsOn: ["editing"],
        required: false,
        maxAttempts: 2,
        input: {},
      },
      {
        key: "render",
        type: "render",
        title: "Render",
        capability: "video.render",
        dependsOn: ["editing", "narration"],
        required: true,
        maxAttempts: 2,
        input: {},
      },
      {
        key: "quality_check",
        type: "quality_check",
        title: "QA",
        capability: "qa.verify",
        dependsOn: ["render"],
        required: true,
        maxAttempts: 2,
        input: {},
      },
      {
        key: "delivery",
        type: "delivery",
        title: "Delivery",
        capability: "delivery.package",
        dependsOn: ["quality_check"],
        required: true,
        maxAttempts: 2,
        input: {},
      },
    ],
    capabilities: selections.map((selection) => ({
      entryId: selection.id,
      name: selection.id,
      type: selection.type,
      role: selection.role,
      kind: "text",
      reason: "test",
      source: "core" as const,
      availability: { available: true, reason: "", providers: [], source: "static" as const },
      licensing: { license: "in-repo", notes: "", requiresReview: false },
      hosting: { requirement: "in-repo" as const, notes: "" },
      pricing: {
        status: "free" as const,
        unit: null,
        inputPerMillionUsd: null,
        outputPerMillionUsd: null,
        notes: "",
      },
    })),
    fallbacks: [],
    models: [
      {
        role: "planning",
        entryId: "model:openai:gpt-4o-mini",
        provider: "openai",
        model: "gpt-4o-mini",
        connectionId: null,
        productionGrade: true,
        available: true,
        reason: "",
      },
      {
        role: "voice",
        entryId: "model:elevenlabs:eleven_multilingual_v2",
        provider: "elevenlabs",
        model: "eleven_multilingual_v2",
        connectionId: null,
        productionGrade: true,
        available: true,
        reason: "",
      },
    ],
    missingRequirements: [],
    creativeDirection: {
      visualMode: "illustrated",
      motionProfile: "minimal",
      layout: "hero",
      narrationMode: "voiceover",
      styleNotes: "",
    },
    estimatedCost: cost,
    assumptions: [],
    unsupportedRequests: [],
    director: {
      mode: "ai",
      model: "gpt-4o-mini",
      llm: "OpenAI",
      usage: [],
      costUsd: null,
      notes: [],
    },
    notes: [],
  };
  return { ...base, ...overrides };
}

describe("blueprint validation", () => {
  it("accepts a valid blueprint with priced and unpriced cost lines handled consistently", () => {
    const blueprint = makeBlueprint();
    expect(validateBlueprint(blueprint)).toEqual([]);
    expect(blueprint.estimatedCost.unpricedCount).toBe(0);
    expect(blueprint.estimatedCost.totalUsd).toBeCloseTo(0.009525);
  });

  it("rejects selected capabilities marked unavailable", () => {
    const blueprint = makeBlueprint();
    blueprint.capabilities = blueprint.capabilities.map((selection) =>
      selection.entryId === "text.generate"
        ? {
            ...selection,
            availability: { ...selection.availability, available: false, reason: "provider down" },
          }
        : selection,
    );
    expect(validateBlueprint(blueprint).join(" ")).toContain(
      'Selected capability "text.generate" is marked unavailable',
    );
  });

  it("rejects stage capabilities that are not selected or are the wrong type", () => {
    const missing = makeBlueprint();
    missing.capabilities = missing.capabilities.filter(
      (selection) => selection.entryId !== "video.render",
    );
    expect(validateBlueprint(missing).join(" ")).toContain(
      'uses capability "video.render" that is not selected',
    );

    const wrongType = makeBlueprint();
    wrongType.stagePlan = wrongType.stagePlan.map((stage) =>
      stage.key === "editing" ? { ...stage, capability: "workflow.native-production" } : stage,
    );
    expect(validateBlueprint(wrongType).join(" ")).toContain("is not an executable tool/engine");
  });

  it("requires model bindings for selected model-backed tools", () => {
    const noVoice = makeBlueprint();
    noVoice.models = noVoice.models.filter((binding) => binding.role !== "voice");
    expect(validateBlueprint(noVoice).join(" ")).toContain("no voice model is bound");

    const noPlanning = makeBlueprint();
    noPlanning.models = noPlanning.models.filter((binding) => binding.role !== "planning");
    expect(validateBlueprint(noPlanning).join(" ")).toContain("no planning model is bound");
  });

  it("requires consistent stage/selection links and a delivery stage", () => {
    const noNarrationStage = makeBlueprint();
    noNarrationStage.stagePlan = noNarrationStage.stagePlan
      .filter((stage) => stage.key !== "narration")
      .map((stage) => (stage.key === "render" ? { ...stage, dependsOn: ["editing"] } : stage));
    expect(validateBlueprint(noNarrationStage).join(" ")).toContain("no narration stage using it");

    const noDelivery = makeBlueprint();
    noDelivery.stagePlan = noDelivery.stagePlan.filter((stage) => stage.type !== "delivery");
    expect(validateBlueprint(noDelivery).join(" ")).toContain("delivery stage");
  });

  it("validates missing requirements and selected alternatives", () => {
    const blueprint = makeBlueprint();
    blueprint.missingRequirements = [
      {
        entryId: "video.generate",
        name: "AI video",
        type: "tool",
        role: "Motion footage",
        reason: "Need motion clips",
        unavailableReason: "No video provider connected",
        alternatives: [
          {
            entryId: "image.generate",
            name: "Images",
            type: "tool",
            available: true,
            reason: "",
            selected: true,
          },
        ],
      },
    ];
    expect(validateBlueprint(blueprint).join(" ")).toContain('Alternative "image.generate"');
    blueprint.capabilities.push({
      entryId: "image.generate",
      name: "Images",
      type: "tool",
      kind: "image",
      role: "Alternative",
      reason: "",
      source: "alternative",
      availability: { available: true, reason: "", providers: [], source: "static" },
      licensing: { license: "api", notes: "", requiresReview: false },
      hosting: { requirement: "provider-api", notes: "" },
      pricing: {
        status: "unpriced",
        unit: null,
        inputPerMillionUsd: null,
        outputPerMillionUsd: null,
        notes: "",
      },
    });
    expect(validateBlueprint(blueprint).join(" ")).not.toContain('Alternative "image.generate"');
  });

  it("rejects an unpriced line with a non-null total", () => {
    const blueprint = makeBlueprint();
    blueprint.estimatedCost = {
      ...blueprint.estimatedCost,
      lines: blueOption(blueprint.estimatedCost),
    } as BlueprintCostEstimate;
    expect(validateBlueprint(blueprint).join(" ")).toContain("Cost total must be null");
  });
});

function blueOption(cost: BlueprintCostEstimate) {
  return [
    ...cost.lines,
    {
      role: "image",
      entryId: "",
      provider: null,
      model: null,
      unit: "images" as const,
      quantity: 3,
      quantityBasis: "test",
      status: "unknown" as const,
      estimatedUsd: null,
      notes: "",
    },
  ];
}

describe("estimateBlueprintCost", () => {
  it("computes estimates only from configured prices and never invents image prices", () => {
    const withImage = estimateBlueprintCost({
      sceneCount: 5,
      durationSeconds: 60,
      hasImages: true,
      hasNarration: true,
      bindings: [
        {
          role: "planning",
          entryId: "m-text",
          provider: "openai",
          model: "gpt-4o-mini",
          pricing: pricedTokens,
        },
        {
          role: "image",
          entryId: "m-image",
          provider: "openai",
          model: "gpt-image-2",
          pricing: {
            status: "unpriced",
            unit: null,
            inputPerMillionUsd: null,
            outputPerMillionUsd: null,
            notes: "",
          },
        },
        {
          role: "voice",
          entryId: "m-voice",
          provider: "elevenlabs",
          model: "eleven_multilingual_v2",
          pricing: pricedCharacters,
        },
      ],
    });
    expect(withImage.unpricedCount).toBe(1);
    expect(withImage.totalUsd).toBeNull();
    expect(withImage.fullyPriced).toBe(false);
    expect(withImage.knownSubtotalUsd).toBeCloseTo(0.009525);
    expect(withImage.lines.find((line) => line.role === "image")?.status).toBe("unpriced");
    expect(withImage.lines.find((line) => line.role === "image")?.estimatedUsd).toBeNull();

    const fullyPriced = estimateBlueprintCost({
      sceneCount: 5,
      durationSeconds: 60,
      hasImages: false,
      hasNarration: true,
      bindings: [
        {
          role: "planning",
          entryId: "m-text",
          provider: "openai",
          model: "gpt-4o-mini",
          pricing: pricedTokens,
        },
        {
          role: "voice",
          entryId: "m-voice",
          provider: "elevenlabs",
          model: "eleven_multilingual_v2",
          pricing: pricedCharacters,
        },
      ],
    });
    expect(fullyPriced.unpricedCount).toBe(0);
    expect(fullyPriced.fullyPriced).toBe(true);
    expect(fullyPriced.totalUsd).toBeCloseTo(0.009525);
    expect(fullyPriced.lines.find((line) => line.role === "planning")?.quantity).toBe(2750 + 2150);
    expect(fullyPriced.lines.find((line) => line.role === "voice")?.quantity).toBe(825);
  });

  it("returns unknown lines when bindings are missing and never fabricates dollar values", () => {
    const result = estimateBlueprintCost({
      sceneCount: 4,
      durationSeconds: 30,
      hasImages: true,
      hasNarration: true,
      bindings: [],
    });
    expect(result.lines.map((line) => line.status)).toEqual(["unknown", "unknown"]);
    expect(result.lines.every((line) => line.estimatedUsd === null)).toBe(true);
    expect(result.totalUsd).toBeNull();
    expect(result.unpricedCount).toBe(2);

    const unpriced = estimateBlueprintCost({
      sceneCount: 4,
      durationSeconds: 30,
      hasImages: false,
      hasNarration: false,
      bindings: [
        {
          role: "planning",
          entryId: "m-text",
          provider: "openai",
          model: "gpt-4.1-mini",
          pricing: {
            status: "unpriced",
            unit: "tokens",
            inputPerMillionUsd: null,
            outputPerMillionUsd: null,
            notes: "",
          },
        },
      ],
    });
    expect(unpriced.totalUsd).toBeNull();
    expect(unpriced.lines[0]?.estimatedUsd).toBeNull();
    expect(unpriced.lines[0]?.status).toBe("unpriced");
  });
});

// silence unused import if catalogue shape evolves
void entry;
