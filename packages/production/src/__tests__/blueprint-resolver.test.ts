import { describe, expect, it } from "vitest";
import {
  BlueprintResolutionError,
  directorBlueprintDecisionSchema,
  resolveBlueprint,
  type DirectorBlueprintDecision,
  type ResolveBlueprintInput,
} from "../blueprint";
import { validateBlueprint, type BlueprintFormat, type CatalogueEntry } from "../catalogue";

const IN_REPO = {
  licensing: { license: "in-repo", notes: "", requiresReview: false },
  hosting: { requirement: "in-repo" as const, notes: "" },
  pricing: {
    status: "free" as const,
    unit: null,
    inputPerMillionUsd: null,
    outputPerMillionUsd: null,
    notes: "",
  },
};

function entry(
  id: string,
  type: CatalogueEntry["type"],
  overrides: Partial<CatalogueEntry> = {},
): CatalogueEntry {
  return {
    id,
    type,
    kind: type === "model" ? "model" : "text",
    name: id,
    purpose: `Purpose of ${id}`,
    description: "",
    inputs: [],
    outputs: [],
    dependencies: [],
    compatibility: [],
    availability: { available: true, reason: "", providers: [], source: "static" },
    ...IN_REPO,
    alternatives: [],
    metadata: {},
    ...overrides,
  };
}

function makeCatalogue(): CatalogueEntry[] {
  const entries: CatalogueEntry[] = [];
  for (const id of [
    "brief.compile",
    "script.compile",
    "storyboard.compile",
    "composition.assemble",
    "text.generate",
    "video.render",
    "qa.verify",
    "delivery.package",
  ]) {
    entries.push(entry(id, id === "text.generate" ? "tool" : "engine"));
  }
  entries.push(
    entry("motion.2d", "engine", { dependencies: ["composition.assemble"] }),
    entry("diagram.builder", "engine", {
      dependencies: ["composition.assemble"],
      alternatives: ["image.generate"],
    }),
    entry("image.generate", "tool", { kind: "image", dependencies: ["composition.assemble"] }),
    entry("audio.narration", "tool", { kind: "audio", dependencies: ["composition.assemble"] }),
    entry("huashu.motion", "tool", {
      kind: "animation",
      dependencies: ["composition.assemble", "video.render"],
    }),
    entry("papercraft.scene", "tool", {
      kind: "animation",
      dependencies: ["composition.assemble", "video.render"],
    }),
    entry("lineart.animation", "tool", {
      kind: "animation",
      dependencies: ["composition.assemble", "video.render"],
    }),
    entry("hyperframes.render", "tool", {
      kind: "render",
      dependencies: ["composition.assemble", "video.render"],
    }),
    entry("browser.studio", "tool", {
      kind: "animation",
      dependencies: ["composition.assemble", "video.render"],
    }),
    entry("hermes.execute", "engine", { kind: "agent" }),
    entry("cli-anything.execute", "tool", { kind: "automation" }),
    entry("baku.render", "engine", { kind: "render" }),
    entry("research.web", "tool", {
      availability: {
        available: false,
        reason: "No web research provider is connected.",
        providers: [],
        source: "static",
      },
    }),
    entry("video.generate", "tool", {
      availability: {
        available: false,
        reason: "No video provider is connected.",
        providers: [],
        source: "static",
      },
      alternatives: ["image.generate", "motion.2d"],
    }),
    entry("render.browser", "tool", {
      availability: {
        available: false,
        reason: "browser-renderer worker is not deployed.",
        providers: [],
        source: "static",
      },
      alternatives: ["composition.assemble", "motion.2d"],
    }),
    entry("character.animate", "tool", {
      availability: {
        available: false,
        reason: "No character animation engine is connected.",
        providers: [],
        source: "static",
      },
      alternatives: ["image.generate", "audio.narration"],
    }),
    entry("audio.music", "tool", {
      availability: {
        available: false,
        reason: "No music provider is connected.",
        providers: [],
        source: "static",
      },
    }),
    entry("visual.analyze", "tool", {
      availability: {
        available: false,
        reason: "Inline visual analysis is not wired.",
        providers: [],
        source: "static",
      },
    }),
    entry("diagram.generate", "tool", {
      availability: {
        available: false,
        reason: "No diagram-generation engine is connected.",
        providers: [],
        source: "static",
      },
      alternatives: ["diagram.builder"],
    }),
    entry("workflow.native-production", "workflow"),
    entry("workflow.explainer-studio", "workflow", {
      availability: {
        available: false,
        reason: "Browser-renderer worker is not deployed.",
        providers: [],
        source: "static",
      },
      alternatives: ["workflow.native-production"],
    }),
    entry("workflow.cinematic-studio", "workflow", {
      availability: {
        available: false,
        reason: "Browser-renderer worker is not deployed.",
        providers: [],
        source: "static",
      },
      alternatives: ["workflow.native-production"],
    }),
    entry("skill:pas", "skill", { metadata: { skillKind: "framework" } }),
    entry("skill:hook", "skill", { metadata: { skillKind: "hook" } }),
    entry("skill:fastcut", "skill", { metadata: { skillKind: "template" } }),
    entry("skill:absorbed", "skill", {
      availability: {
        available: false,
        reason: "Requires capability evaluation approval (status: pending).",
        providers: [],
        source: "evaluation",
      },
      metadata: { skillKind: "framework" },
    }),
    entry("model:openai:gpt-4.1-mini", "model", {
      metadata: {
        role: "planning",
        provider: "openai",
        model: "gpt-4.1-mini",
        connectionId: "conn-text",
      },
      pricing: {
        status: "configured",
        unit: "tokens",
        inputPerMillionUsd: 0.4,
        outputPerMillionUsd: 1.6,
        notes: "",
      },
      alternatives: ["model:gemini:gemini-2.5-flash"],
    }),
    entry("model:gemini:gemini-2.5-flash", "model", {
      metadata: {
        role: "planning",
        provider: "gemini",
        model: "gemini-2.5-flash",
        connectionId: "conn-gemini",
      },
      pricing: {
        status: "unpriced",
        unit: "tokens",
        inputPerMillionUsd: null,
        outputPerMillionUsd: null,
        notes: "",
      },
      alternatives: ["model:openai:gpt-4.1-mini"],
    }),
    entry("model:openai:gpt-image-2", "model", {
      metadata: {
        role: "image",
        provider: "openai",
        model: "gpt-image-2",
        connectionId: "conn-img",
      },
      pricing: {
        status: "unpriced",
        unit: "images",
        inputPerMillionUsd: null,
        outputPerMillionUsd: null,
        notes: "",
      },
    }),
    entry("model:elevenlabs:eleven_multilingual_v2", "model", {
      metadata: {
        role: "voice",
        provider: "elevenlabs",
        model: "eleven_multilingual_v2",
        connectionId: "conn-voice",
      },
      pricing: {
        status: "configured",
        unit: "characters",
        inputPerMillionUsd: 10,
        outputPerMillionUsd: null,
        notes: "",
      },
    }),
  );
  return entries;
}

const FORMAT: BlueprintFormat = {
  platform: "youtube",
  aspectRatio: "16:9",
  durationSeconds: 45,
  width: 1920,
  height: 1080,
  fps: 30,
};

function decision(overrides: Partial<DirectorBlueprintDecision>): DirectorBlueprintDecision {
  return directorBlueprintDecisionSchema.parse({
    title: "Test blueprint",
    summary: "Test",
    requestedCapabilities: [
      { id: "audio.narration", role: "Voiceover", reason: "Narration", priority: "required" },
    ],
    skillIds: [],
    models: [],
    workflowId: "workflow.native-production",
    sceneCount: 5,
    creativeDirection: {
      visualMode: "illustrated",
      motionProfile: "minimal",
      layout: "hero",
      narrationMode: "voiceover",
      styleNotes: "",
    },
    assumptions: [],
    notes: [],
    ...overrides,
  });
}

function resolve(decisionValue: DirectorBlueprintDecision, format = FORMAT) {
  const input: ResolveBlueprintInput = {
    intent: "Test intent",
    format,
    decision: decisionValue,
    catalogue: makeCatalogue(),
    director: { model: "gpt-4.1-mini", llm: "OpenAI", usage: [], costUsd: null },
  };
  return resolveBlueprint(input);
}

const SCENARIOS: Record<string, DirectorBlueprintDecision> = {
  explainer2d: decision({
    title: "2D animated explainer",
    requestedCapabilities: [
      {
        id: "image.generate",
        role: "Illustrated scene visuals",
        reason: "2D explainer needs scene art",
        priority: "required",
      },
      {
        id: "audio.narration",
        role: "Voiceover",
        reason: "Explain the concept",
        priority: "required",
      },
      {
        id: "motion.2d",
        role: "Animated 2D motion",
        reason: "Animated explainer",
        priority: "required",
      },
      {
        id: "workflow.explainer-studio",
        role: "Animated 2D templates",
        reason: "Template-based explainer",
        priority: "preferred",
      },
    ],
    skillIds: ["skill:pas", "skill:fastcut"],
    models: [
      { role: "planning", entryId: "model:openai:gpt-4.1-mini" },
      { role: "image", entryId: "model:openai:gpt-image-2" },
      { role: "voice", entryId: "model:elevenlabs:eleven_multilingual_v2" },
    ],
    creativeDirection: {
      visualMode: "animated-2d",
      motionProfile: "kinetic",
      layout: "hero",
      narrationMode: "voiceover",
      styleNotes: "Playful motion",
    },
  }),
  cinematic3d: decision({
    title: "Cinematic 3D documentary",
    requestedCapabilities: [
      {
        id: "research.web",
        role: "Archival research",
        reason: "Documentary needs sources",
        priority: "required",
      },
      {
        id: "video.generate",
        role: "Cinematic motion clips",
        reason: "Documentary footage",
        priority: "required",
      },
      { id: "render.browser", role: "3D scenes", reason: "3D look", priority: "required" },
      { id: "audio.music", role: "Score", reason: "Cinematic score", priority: "required" },
      { id: "image.generate", role: "Cinematic stills", reason: "Visuals", priority: "required" },
      {
        id: "audio.narration",
        role: "Documentary narration",
        reason: "Voiceover",
        priority: "required",
      },
      {
        id: "workflow.cinematic-studio",
        role: "Cinematic templates",
        reason: "Cinematic look",
        priority: "preferred",
      },
    ],
    skillIds: ["skill:hook"],
    models: [
      { role: "planning", entryId: "model:gemini:gemini-2.5-flash" },
      { role: "image", entryId: "model:openai:gpt-image-2" },
      { role: "voice", entryId: "model:elevenlabs:eleven_multilingual_v2" },
    ],
    creativeDirection: {
      visualMode: "cinematic-stills",
      motionProfile: "cinematic",
      layout: "hero",
      narrationMode: "voiceover",
      styleNotes: "Cinematic",
    },
  }),
  character: decision({
    title: "Character-driven story",
    requestedCapabilities: [
      {
        id: "character.animate",
        role: "Character animation",
        reason: "Character acting",
        priority: "required",
      },
      {
        id: "image.generate",
        role: "Character stills",
        reason: "Consistent characters",
        priority: "required",
      },
      {
        id: "audio.narration",
        role: "Dialogue voices",
        reason: "Characters speak",
        priority: "required",
      },
    ],
    skillIds: ["skill:pas"],
    models: [
      { role: "planning", entryId: "model:openai:gpt-4.1-mini" },
      { role: "image", entryId: "model:openai:gpt-image-2" },
      { role: "voice", entryId: "model:elevenlabs:eleven_multilingual_v2" },
    ],
    creativeDirection: {
      visualMode: "character-stills",
      motionProfile: "cinematic",
      layout: "hero",
      narrationMode: "dialogue",
      styleNotes: "Character voices",
    },
  }),
  diagram: decision({
    title: "Diagram-heavy educational",
    requestedCapabilities: [
      {
        id: "diagram.generate",
        role: "Auto diagrams",
        reason: "Diagram-heavy content",
        priority: "preferred",
      },
      {
        id: "diagram.builder",
        role: "Native step diagrams",
        reason: "Diagram-heavy content",
        priority: "required",
      },
      {
        id: "audio.narration",
        role: "Teacher narration",
        reason: "Explain steps",
        priority: "required",
      },
    ],
    skillIds: ["skill:pas", "skill:hook"],
    models: [
      { role: "planning", entryId: "model:openai:gpt-4.1-mini" },
      { role: "voice", entryId: "model:elevenlabs:eleven_multilingual_v2" },
    ],
    creativeDirection: {
      visualMode: "diagram-first",
      motionProfile: "minimal",
      layout: "diagram",
      narrationMode: "voiceover",
      styleNotes: "Step-by-step",
    },
  }),
  review: decision({
    title: "Voiceover-driven movie review",
    requestedCapabilities: [
      {
        id: "audio.narration",
        role: "Primary voiceover",
        reason: "Voiceover-driven review",
        priority: "required",
      },
      {
        id: "image.generate",
        role: "Film-style stills",
        reason: "Supporting visuals",
        priority: "required",
      },
      { id: "research.web", role: "Film research", reason: "Fact-check", priority: "required" },
      {
        id: "visual.analyze",
        role: "Footage analysis",
        reason: "Analyse scenes",
        priority: "required",
      },
      { id: "video.generate", role: "Film clips", reason: "Review clips", priority: "required" },
      { id: "audio.music", role: "Score", reason: "Mood", priority: "preferred" },
    ],
    skillIds: ["skill:hook"],
    models: [
      { role: "planning", entryId: "model:openai:gpt-4.1-mini" },
      { role: "image", entryId: "model:openai:gpt-image-2" },
      { role: "voice", entryId: "model:elevenlabs:eleven_multilingual_v2" },
    ],
    creativeDirection: {
      visualMode: "voiceover-led",
      motionProfile: "cinematic",
      layout: "hero",
      narrationMode: "voiceover",
      styleNotes: "Voice-first",
    },
  }),
};

describe("intent → capability blueprint resolution", () => {
  it("resolves all five intents to valid, meaningfully different blueprints", () => {
    const results = Object.fromEntries(
      Object.entries(SCENARIOS).map(([key, value]) => [key, resolve(value)]),
    );
    for (const [key, blueprint] of Object.entries(results)) {
      expect(validateBlueprint(blueprint), `${key} should be valid`).toEqual([]);
      expect(blueprint.workflow.entryId).toBe("workflow.native-production");
    }
    // Distinct capability selections across every scenario.
    const ids = Object.values(results).map((blueprint) =>
      blueprint.capabilities
        .map((selection) => selection.entryId)
        .sort()
        .join("|"),
    );
    expect(new Set(ids).size).toBe(5);

    // 1. 2D animated explainer: images + motion + narration, no missing core; unavailable workflow gap + native alternative.
    const explainer = results.explainer2d!;
    // Compatible model fallbacks come from the blueprint (planning has an alternative; image/voice have none in fixtures).
    expect(
      explainer.fallbacks
        .find((item) => item.role === "planning")
        ?.options.map((item) => item.entryId),
    ).toEqual(["model:gemini:gemini-2.5-flash"]);
    expect(explainer.fallbacks.find((item) => item.role === "image")?.options).toEqual([]);
    expect(explainer.fallbacks.find((item) => item.role === "voice")?.options).toEqual([]);
    expect(explainer.capabilities.map((item) => item.entryId)).toEqual(
      expect.arrayContaining([
        "image.generate",
        "audio.narration",
        "motion.2d",
        "skill:pas",
        "skill:fastcut",
      ]),
    );
    expect(explainer.stagePlan.map((stage) => stage.type)).toEqual(
      expect.arrayContaining(["assets", "narration", "editing"]),
    );
    expect(explainer.stagePlan.find((stage) => stage.type === "editing")?.input).toMatchObject({
      motionProfile: "kinetic",
      layout: "hero",
    });
    expect(explainer.missingRequirements.map((item) => item.entryId)).toEqual([
      "workflow.explainer-studio",
    ]);
    expect(
      explainer.missingRequirements[0]?.alternatives.find(
        (alt) => alt.entryId === "workflow.native-production",
      )?.selected,
    ).toBe(true);

    // 2. Cinematic 3D documentary: all 3D/video/research/music gaps surfaced; stills + native motion selected as alternatives.
    const cinematic = results.cinematic3d!;
    expect(cinematic.missingRequirements.map((item) => item.entryId).sort()).toEqual(
      [
        "audio.music",
        "render.browser",
        "research.web",
        "video.generate",
        "workflow.cinematic-studio",
      ].sort(),
    );
    expect(cinematic.capabilities.map((item) => item.entryId)).toEqual(
      expect.arrayContaining(["image.generate", "audio.narration", "motion.2d"]),
    );
    const videoGap = cinematic.missingRequirements.find(
      (item) => item.entryId === "video.generate",
    );
    expect(
      videoGap?.alternatives
        .filter((alt) => alt.selected)
        .map((alt) => alt.entryId)
        .sort(),
    ).toEqual(["image.generate", "motion.2d"].sort());
    expect(cinematic.stagePlan.find((stage) => stage.type === "editing")?.input).toMatchObject({
      motionProfile: "cinematic",
    });
    // Gemini planning model chosen for documentary; cost line stays unpriced for tokens → total null.
    expect(cinematic.models.find((binding) => binding.role === "planning")?.provider).toBe(
      "gemini",
    );
    expect(cinematic.estimatedCost.totalUsd).toBeNull();
    expect(cinematic.estimatedCost.unpricedCount).toBeGreaterThan(0);

    // 3. Character story: character.animate gap with stills + dialogue narration alternatives; dialogue mode.
    const character = results.character!;
    expect(character.missingRequirements.map((item) => item.entryId)).toEqual([
      "character.animate",
    ]);
    const characterGap = character.missingRequirements[0]!;
    expect(
      characterGap.alternatives
        .filter((alt) => alt.selected)
        .map((alt) => alt.entryId)
        .sort(),
    ).toEqual(["audio.narration", "image.generate"].sort());
    expect(character.stagePlan.find((stage) => stage.type === "narration")?.input).toMatchObject({
      role: "dialogue",
    });
    expect(character.creativeDirection.narrationMode).toBe("dialogue");

    // 4. Diagram-heavy: no images/assets stage; native diagram builder selected; auto diagram gap documented.
    const diagram = results.diagram!;
    expect(diagram.capabilities.map((item) => item.entryId)).toEqual(
      expect.arrayContaining(["diagram.builder", "audio.narration"]),
    );
    expect(diagram.capabilities.map((item) => item.entryId)).not.toContain("image.generate");
    expect(diagram.stagePlan.map((stage) => stage.type)).not.toContain("assets");
    expect(diagram.stagePlan.find((stage) => stage.type === "editing")?.input).toMatchObject({
      layout: "diagram",
    });
    expect(diagram.missingRequirements.map((item) => item.entryId)).toEqual(["diagram.generate"]);
    expect(
      diagram.missingRequirements[0]?.alternatives.find((alt) => alt.entryId === "diagram.builder")
        ?.selected,
    ).toBe(true);
    expect(diagram.models.map((binding) => binding.role)).toEqual(["planning", "voice"]);
    // Fully priced: planning tokens + voice characters are configured → total is computed from real prices.
    expect(diagram.estimatedCost.fullyPriced).toBe(true);
    expect(diagram.estimatedCost.totalUsd).toBeCloseTo(0.01073, 5);

    // 5. Voiceover-driven review: research/analysis/clip gaps surfaced; voice + stills selected; narration role stays voiceover.
    const review = results.review!;
    expect(review.missingRequirements.map((item) => item.entryId).sort()).toEqual(
      ["research.web", "video.generate", "visual.analyze", "audio.music"].sort(),
    );
    expect(review.stagePlan.find((stage) => stage.type === "narration")?.input).toMatchObject({
      role: "voiceover",
    });
    expect(review.estimatedCost.totalUsd).toBeNull(); // image line is unpriced
    // Planning estimate uses the configured token rate when pricing exists.
    const reviewPlanning = review.estimatedCost.lines.find((line) => line.role === "planning");
    expect(reviewPlanning?.estimatedUsd).toBeCloseTo(0.00454, 6);
  });

  it("records unknown capability ids as unsupported requests and reports unavailable skills without selecting them", () => {
    const blueprint = resolve(
      decision({
        requestedCapabilities: [
          {
            id: "hologram.render",
            role: "Holograms",
            reason: "Nice to have",
            priority: "preferred",
          },
          { id: "audio.narration", role: "Voiceover", reason: "Narration", priority: "required" },
        ],
        skillIds: ["skill:absorbed", "not-a-skill"],
        models: [
          { role: "planning", entryId: "model:missing-provider:foo" },
          { role: "voice", entryId: "model:elevenlabs:eleven_multilingual_v2" },
        ],
      }),
    );
    expect(validateBlueprint(blueprint)).toEqual([]);
    expect(blueprint.unsupportedRequests.map((item) => item.entryId).sort()).toEqual(
      ["hologram.render", "not-a-skill"].sort(),
    );
    const skillGap = blueprint.missingRequirements.find(
      (item) => item.entryId === "skill:absorbed",
    );
    expect(skillGap?.unavailableReason).toContain("evaluation");
    expect(blueprint.capabilities.map((item) => item.entryId)).not.toContain("skill:absorbed");
    // Unknown planning model falls back to the first available planning model.
    expect(blueprint.models.find((binding) => binding.role === "planning")?.entryId).toBe(
      "model:openai:gpt-4.1-mini",
    );
    expect(blueprint.director.notes.join(" ")).toContain("model:missing-provider:foo");
  });

  it("binds an available alternative when the requested model is unavailable", () => {
    const catalogue = makeCatalogue().map((item) =>
      item.id === "model:openai:gpt-4.1-mini"
        ? {
            ...item,
            availability: {
              available: false,
              reason: "OpenAI connection unhealthy.",
              providers: [],
              source: "runtime" as const,
            },
          }
        : item,
    );
    const blueprint = resolveBlueprint({
      intent: "Test",
      format: FORMAT,
      decision: decision({
        models: [{ role: "planning", entryId: "model:openai:gpt-4.1-mini" }],
      }),
      catalogue,
      director: { model: "test", llm: "test", usage: [], costUsd: null },
    });
    expect(validateBlueprint(blueprint)).toEqual([]);
    expect(blueprint.models.find((binding) => binding.role === "planning")?.entryId).toBe(
      "model:gemini:gemini-2.5-flash",
    );
    const gap = blueprint.missingRequirements.find(
      (item) => item.entryId === "model:openai:gpt-4.1-mini",
    );
    expect(
      gap?.alternatives.find((alt) => alt.entryId === "model:gemini:gemini-2.5-flash")?.selected,
    ).toBe(true);
    expect(blueprint.models.find((binding) => binding.role === "voice")?.connectionId).toBe(
      "conn-voice",
    );
  });

  it("adds completeness dependencies (narration, hero visuals, motion) instead of leaving implied tools out", () => {
    const heroOnly = resolve(
      decision({
        requestedCapabilities: [
          {
            id: "text.generate",
            role: "Script generation",
            reason: "Writing",
            priority: "required",
          },
        ],
        creativeDirection: {
          visualMode: "illustrated",
          motionProfile: "kinetic",
          layout: "hero",
          narrationMode: "voiceover",
          styleNotes: "",
        },
      }),
    );
    expect(validateBlueprint(heroOnly)).toEqual([]);
    for (const id of ["image.generate", "audio.narration", "motion.2d"]) {
      expect(heroOnly.capabilities.map((item) => item.entryId)).toContain(id);
    }
    expect(heroOnly.stagePlan.map((stage) => stage.type)).toEqual(
      expect.arrayContaining(["assets", "narration"]),
    );
    expect(heroOnly.missingRequirements).toEqual([]);
    expect(heroOnly.director.notes.join(" ")).toContain("Completeness: audio.narration added");
    expect(heroOnly.director.notes.join(" ")).toContain("Completeness: image.generate added");
    expect(heroOnly.director.notes.join(" ")).toContain("Completeness: motion.2d added");
    // Auto-added capabilities get real model bindings for their roles.
    expect(heroOnly.models.map((binding) => binding.role).sort()).toEqual(
      ["image", "planning", "voice"].sort(),
    );

    const diagramOnly = resolve(
      decision({
        requestedCapabilities: [
          {
            id: "diagram.builder",
            role: "Native diagrams",
            reason: "Diagram-led",
            priority: "required",
          },
        ],
        creativeDirection: {
          visualMode: "diagram-first",
          motionProfile: "minimal",
          layout: "diagram",
          narrationMode: "voiceover",
          styleNotes: "",
        },
      }),
    );
    expect(validateBlueprint(diagramOnly)).toEqual([]);
    expect(diagramOnly.capabilities.map((item) => item.entryId)).toContain("audio.narration");
    expect(diagramOnly.capabilities.map((item) => item.entryId)).not.toContain("image.generate");
    expect(diagramOnly.stagePlan.map((stage) => stage.type)).not.toContain("assets");
    expect(diagramOnly.stagePlan.map((stage) => stage.type)).toContain("narration");
  });

  it("turns needed items from the unavailable capability review into reported gaps with alternatives", () => {
    const blueprint = resolve(
      decision({
        requestedCapabilities: [
          { id: "audio.narration", role: "Narration", reason: "Voiceover", priority: "required" },
        ],
        unavailableAssessment: [
          {
            entryId: "render.browser",
            needed: true,
            role: "3D scenes",
            reason: "3D look requires browser rendering.",
          },
          { entryId: "research.web", needed: true, role: "Research", reason: "Needs sources." },
          { entryId: "audio.music", needed: false, role: "Score", reason: "No score requested." },
          {
            entryId: "workflow.cinematic-studio",
            needed: true,
            role: "Cinematic templates",
            reason: "Cinematic look.",
          },
        ],
      }),
    );
    expect(validateBlueprint(blueprint)).toEqual([]);
    expect(blueprint.missingRequirements.map((item) => item.entryId).sort()).toEqual(
      ["render.browser", "research.web", "workflow.cinematic-studio"].sort(),
    );
    const browserGap = blueprint.missingRequirements.find(
      (item) => item.entryId === "render.browser",
    );
    expect(browserGap?.alternatives.find((alt) => alt.entryId === "motion.2d")?.selected).toBe(
      true,
    );
    expect(
      blueprint.missingRequirements.find((item) => item.entryId === "audio.music"),
    ).toBeUndefined();
    expect(blueprint.workflow.entryId).toBe("workflow.native-production");
  });

  it("refuses to plan when a core engine or native workflow is unavailable", () => {
    const catalogue = makeCatalogue().map((item) =>
      item.id === "video.render"
        ? {
            ...item,
            availability: {
              available: false,
              reason: "render worker down",
              providers: [],
              source: "runtime" as const,
            },
          }
        : item,
    );
    expect(() =>
      resolveBlueprint({
        intent: "Test",
        format: FORMAT,
        decision: decision({}),
        catalogue,
        director: { model: "test", llm: "test", usage: [], costUsd: null },
      }),
    ).toThrow(BlueprintResolutionError);
  });

  it("excludes mock/test providers from bindings and fallbacks and prefers cross-provider fallbacks", () => {
    const catalogue = makeCatalogue();
    catalogue.push(
      entry("model:gemini:gemini-3-pro-image", "model", {
        metadata: {
          role: "image",
          provider: "gemini",
          model: "gemini-3-pro-image",
          connectionId: "conn-gemini",
        },
      }),
      entry("model:openai:gpt-image-3", "model", {
        metadata: {
          role: "image",
          provider: "openai",
          model: "gpt-image-3",
          connectionId: "conn-img",
        },
      }),
      entry("model:mock:mock-v1", "model", {
        metadata: {
          role: "voice",
          provider: "mock",
          model: "mock-v1",
          connectionId: "mock",
        },
      }),
      entry("model:mock:mock-image-1", "model", {
        metadata: {
          role: "image",
          provider: "mock",
          model: "mock-image-1",
          connectionId: null,
        },
      }),
      entry("model:mock:mock-director-1", "model", {
        metadata: {
          role: "planning",
          provider: "mock",
          model: "mock-director-1",
          connectionId: "mock",
        },
      }),
    );
    const decisionValue = decision({
      requestedCapabilities: [
        {
          id: "image.generate",
          role: "Illustrated scene visuals",
          reason: "Scene art",
          priority: "required",
        },
        {
          id: "audio.narration",
          role: "Voiceover",
          reason: "Narration",
          priority: "required",
        },
      ],
      models: [
        { role: "planning", entryId: "model:mock:mock-director-1" },
        { role: "image", entryId: "model:openai:gpt-image-2" },
        { role: "voice", entryId: "model:mock:mock-v1" },
      ],
    });
    const blueprint = resolveBlueprint({
      intent: "Test fallback safety",
      format: FORMAT,
      decision: decisionValue,
      catalogue,
      director: { model: "gpt-4.1-mini", llm: "OpenAI", usage: [], costUsd: null },
    });
    const image = blueprint.models.find((binding) => binding.role === "image");
    const voice = blueprint.models.find((binding) => binding.role === "voice");
    const planning = blueprint.models.find((binding) => binding.role === "planning");
    expect(image).toMatchObject({
      provider: "openai",
      model: "gpt-image-2",
      productionGrade: true,
    });
    expect(voice).toMatchObject({ provider: "elevenlabs", productionGrade: true });
    expect(planning?.provider).not.toBe("mock");
    expect(planning?.productionGrade).toBe(true);
    const imageFallback = blueprint.fallbacks.find((item) => item.role === "image")!;
    expect(imageFallback.options[0]).toMatchObject({
      provider: "gemini",
      model: "gemini-3-pro-image",
      productionGrade: true,
    });
    expect(imageFallback.options.some((option) => option.provider === "mock")).toBe(false);
    expect(blueprint.fallbacks.find((item) => item.role === "voice")!.options).toEqual([]);
    expect(
      blueprint.fallbacks
        .find((item) => item.role === "planning")!
        .options.every((option) => option.provider !== "mock"),
    ).toBe(true);
  });

  it("allocates scene_production stages across selected Wave 1 scene engines", () => {
    const blueprint = resolve(
      decision({
        sceneCount: 5,
        requestedCapabilities: [
          {
            id: "huashu.motion",
            role: "Opening kinetic typography",
            reason: "opening",
            priority: "required",
          },
          {
            id: "lineart.animation",
            role: "Closing line-art scene",
            reason: "closing",
            priority: "required",
          },
          {
            id: "image.generate",
            role: "Generated stills",
            reason: "middle scene",
            priority: "required",
          },
          { id: "audio.narration", role: "Voiceover", reason: "narration", priority: "required" },
        ],
        models: [
          { role: "planning", entryId: "model:openai:gpt-4.1-mini" },
          { role: "image", entryId: "model:openai:gpt-image-2" },
          { role: "voice", entryId: "model:elevenlabs:eleven_multilingual_v2" },
        ],
      }),
    );
    const sceneStages = blueprint.stagePlan.filter((stage) => stage.type === "scene_production");
    expect(sceneStages.map((stage) => stage.capability)).toEqual([
      "huashu.motion",
      "lineart.animation",
    ]);
    expect(sceneStages[0]?.input).toMatchObject({
      engine: "huashu.motion",
      engineIndex: 0,
      engineCount: 2,
      reserveSceneForImages: true,
      mode: "scene_clips",
    });
    expect(sceneStages[1]?.input).toMatchObject({
      engine: "lineart.animation",
      engineIndex: 1,
      engineCount: 2,
      reserveSceneForImages: true,
    });
    const render = blueprint.stagePlan.find((stage) => stage.type === "render")!;
    expect(render.dependsOn).toEqual(
      expect.arrayContaining(["scene_production", "scene_production_2"]),
    );
    expect(validateBlueprint(blueprint)).toEqual([]);
  });

  it("allocates a browser.studio scene_production stage for a Browser Studio production", () => {
    const blueprint = resolve(
      decision({
        sceneCount: 3,
        requestedCapabilities: [
          {
            id: "browser.studio",
            role: "AI Browser Studio scene",
            reason: "browser-native animation",
            priority: "required",
          },
          {
            id: "image.generate",
            role: "Generated still",
            reason: "closing scene",
            priority: "required",
          },
          { id: "audio.narration", role: "Voiceover", reason: "narration", priority: "required" },
        ],
        models: [
          { role: "planning", entryId: "model:openai:gpt-4.1-mini" },
          { role: "image", entryId: "model:openai:gpt-image-2" },
          { role: "voice", entryId: "model:elevenlabs:eleven_multilingual_v2" },
        ],
      }),
    );
    const sceneStages = blueprint.stagePlan.filter((stage) => stage.type === "scene_production");
    expect(sceneStages.map((stage) => stage.capability)).toEqual(["browser.studio"]);
    expect(sceneStages[0]?.input).toMatchObject({
      engine: "browser.studio",
      engineCount: 1,
      engineIndex: 0,
      reserveSceneForImages: true,
      mode: "scene_clips",
    });
    expect(blueprint.capabilities.some((selection) => selection.entryId === "browser.studio")).toBe(
      true,
    );
    expect(validateBlueprint(blueprint)).toEqual([]);
  });

  it("rejects a scene engine selected without a scene_production stage", () => {
    const blueprint = resolve(
      decision({
        sceneCount: 3,
        requestedCapabilities: [
          {
            id: "hyperframes.render",
            role: "HTML motion",
            reason: "custom HTML",
            priority: "required",
          },
          { id: "audio.narration", role: "Voiceover", reason: "narration", priority: "required" },
        ],
        models: [
          { role: "planning", entryId: "model:openai:gpt-4.1-mini" },
          { role: "voice", entryId: "model:elevenlabs:eleven_multilingual_v2" },
        ],
      }),
    );
    const broken = {
      ...blueprint,
      stagePlan: blueprint.stagePlan.filter((stage) => stage.type !== "scene_production"),
    };
    expect(validateBlueprint(broken).join(" ")).toContain(
      'Scene engine "hyperframes.render" is selected but no scene_production stage uses it.',
    );
  });

  it("includes a cost estimate computed only from configured prices", () => {
    const explainer = resolve(SCENARIOS.explainer2d!);
    const planning = explainer.estimatedCost.lines.find((line) => line.role === "planning");
    // 5 scenes: in 2,750 tokens, out 2,150 tokens at $0.40/$1.60 per million.
    expect(planning?.estimatedUsd).toBeCloseTo(0.00454, 6);
    const voice = explainer.estimatedCost.lines.find((line) => line.role === "voice");
    // 45s × 2.5 words/s × 5.5 chars = 619 chars at $10 per million.
    expect(voice?.quantity).toBe(619);
    expect(voice?.estimatedUsd).toBeCloseTo(0.00619, 6);
    expect(explainer.estimatedCost.lines.find((line) => line.role === "image")?.status).toBe(
      "unpriced",
    );
    expect(explainer.estimatedCost.totalUsd).toBeNull();
    expect(explainer.estimatedCost.knownSubtotalUsd).toBeCloseTo(0.01073, 6);
  });

  it("includes Batch 1 agent/tool sidecar stages after delivery when selected", () => {
    const blueprint = resolve(
      decision({
        requestedCapabilities: [
          {
            id: "hermes.execute",
            role: "Autonomous agent task",
            reason: "Research + automation",
            priority: "preferred",
          },
          {
            id: "cli-anything.execute",
            role: "Blender CLI automation",
            reason: "Structured 3D CLI work",
            priority: "preferred",
          },
          {
            id: "baku.render",
            role: "Headless Blender 3D",
            reason: "Advanced 3D preview",
            priority: "preferred",
          },
          { id: "audio.narration", role: "Voiceover", reason: "narration", priority: "required" },
        ],
        models: [
          { role: "planning", entryId: "model:openai:gpt-4.1-mini" },
          { role: "voice", entryId: "model:elevenlabs:eleven_multilingual_v2" },
        ],
      }),
    );
    const sidecars = blueprint.stagePlan.filter((stage) => stage.type === "research");
    expect(sidecars.map((stage) => stage.capability)).toEqual([
      "hermes.execute",
      "cli-anything.execute",
      "baku.render",
    ]);
    expect(
      sidecars.every((stage) => stage.dependsOn.includes("delivery") && stage.required === false),
    ).toBe(true);
    expect(validateBlueprint(blueprint)).toEqual([]);
  });
});
