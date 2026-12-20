import { z } from "zod";
import {
  BLUEPRINT_MODEL_ROLES,
  blueprintCreativeDirectionSchema,
  estimateBlueprintCost,
  productionBlueprintSchema,
  type BlueprintModelBinding,
  type BlueprintModelRole,
  type BlueprintSelection,
  type CatalogueEntry,
  type ProductionBlueprint,
  type BlueprintMissingRequirement,
  type BlueprintFormat,
} from "./catalogue";
import { isTestProviderReference } from "./provider-safety";
import { SCENE_ENGINE_IDS, SCENE_ENGINE_LABELS, type SceneEngineId } from "./scene-engines";
import { type UsageRecord } from "./schema";

/**
 * Pure intent → capability blueprint resolver. The AI Director proposes what
 * the intent needs; this resolver enforces every invariant against the live
 * catalogue: unavailable capabilities are reported (never selected), available
 * alternatives are selected instead, dependencies are closed, model bindings
 * are resolved, a validated stage plan is produced and costs are estimated
 * only from configured pricing.
 */

export const directorBlueprintDecisionSchema = z.object({
  title: z.string().trim().min(2).max(160),
  summary: z.string().trim().max(700).default(""),
  requestedCapabilities: z
    .array(
      z.object({
        id: z.string().trim().min(2).max(180),
        role: z.string().trim().min(1).max(200),
        reason: z.string().trim().max(400).default(""),
        priority: z.enum(["required", "preferred"]).default("required"),
      }),
    )
    .min(1)
    .max(24),
  skillIds: z.array(z.string().trim().max(180)).max(6).default([]),
  models: z
    .array(
      z.object({
        role: z.enum(BLUEPRINT_MODEL_ROLES),
        entryId: z.string().trim().max(180),
      }),
    )
    .max(6)
    .default([]),
  workflowId: z.string().trim().max(180).default("workflow.native-production"),
  sceneCount: z.number().int().min(2).max(20),
  creativeDirection: blueprintCreativeDirectionSchema,
  /** Review of every unavailable catalogue entry: genuinely needed or not. */
  unavailableAssessment: z
    .array(
      z.object({
        entryId: z.string().trim().min(2).max(180),
        needed: z.boolean(),
        role: z.string().trim().max(200).default(""),
        reason: z.string().trim().max(400).default(""),
      }),
    )
    .max(24)
    .default([]),
  assumptions: z.array(z.string().max(300)).max(8).default([]),
  notes: z.array(z.string().max(400)).max(8).default([]),
});
export type DirectorBlueprintDecision = z.infer<typeof directorBlueprintDecisionSchema>;

export class BlueprintResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlueprintResolutionError";
  }
}

const CORE_STAGE_CAPABILITIES: Array<{ id: string; role: string }> = [
  { id: "brief.compile", role: "Creative brief" },
  { id: "script.compile", role: "Script" },
  { id: "storyboard.compile", role: "Storyboard" },
  { id: "composition.assemble", role: "Editing / Video Core composition" },
  { id: "text.generate", role: "AI Director planning and script generation" },
  { id: "video.render", role: "Native MP4 render" },
  { id: "qa.verify", role: "Quality checks" },
  { id: "delivery.package", role: "Delivery package (AWAITING REVIEW)" },
];

export interface ResolveBlueprintInput {
  intent: string;
  format: BlueprintFormat;
  decision: DirectorBlueprintDecision;
  catalogue: readonly CatalogueEntry[];
  director: {
    model: string | null;
    llm: string | null;
    usage: UsageRecord[];
    costUsd: number | null;
    notes?: string[];
  };
}

type SelectionMeta = {
  role: string;
  reason: string;
  source: BlueprintSelection["source"];
};

export function resolveBlueprint(input: ResolveBlueprintInput): ProductionBlueprint {
  const { decision, format } = input;
  const byId = new Map(input.catalogue.map((entry) => [entry.id, entry]));
  const notes: string[] = [...(input.director.notes ?? [])];
  const unsupportedRequests: Array<{ entryId: string; role: string }> = [];
  // Gaps the Director marked as genuinely needed in its unavailable review are
  // treated as explicit requests, so they are reported with alternatives.
  const requestedCapabilities = [
    ...decision.requestedCapabilities,
    ...decision.unavailableAssessment
      .filter((item) => item.needed)
      .map((item) => ({
        id: item.entryId,
        role: item.role || "Needed by the intent",
        reason:
          item.reason ||
          "Identified as a genuine requirement in the unavailable capability review.",
        priority: "required" as const,
      })),
  ];
  const selection = new Map<string, SelectionMeta>();
  const missing: BlueprintMissingRequirement[] = [];

  const addSelected = (entry: CatalogueEntry, meta: SelectionMeta): void => {
    if (!entry.availability.available) return;
    if (selection.has(entry.id)) return;
    selection.set(entry.id, {
      role: meta.role.slice(0, 240),
      reason: meta.reason.slice(0, 600),
      source: meta.source,
    });
  };

  const recordMissing = (entry: CatalogueEntry, role: string, reason: string): void => {
    if (selection.has(entry.id)) return;
    if (missing.some((item) => item.entryId === entry.id)) return;
    missing.push({
      entryId: entry.id,
      name: entry.name,
      type: entry.type,
      role: role.slice(0, 200),
      reason: reason.slice(0, 600),
      unavailableReason: (entry.availability.reason || "Not available.").slice(0, 600),
      alternatives: entry.alternatives
        .map((alternativeId) => byId.get(alternativeId))
        .filter((alternative): alternative is CatalogueEntry => Boolean(alternative))
        .map((alternative) => ({
          entryId: alternative.id,
          name: alternative.name,
          type: alternative.type,
          available: alternative.availability.available,
          reason: alternative.availability.reason ?? "",
          selected: selection.has(alternative.id),
        })),
    });
  };

  const handleUnavailable = (
    entry: CatalogueEntry,
    role: string,
    reason: string,
    selectAlternatives: boolean,
  ): void => {
    if (selectAlternatives) {
      for (const alternativeId of entry.alternatives) {
        const alternative = byId.get(alternativeId);
        if (!alternative || !alternative.availability.available) continue;
        if (
          alternative.type !== "tool" &&
          alternative.type !== "engine" &&
          alternative.type !== "workflow"
        ) {
          continue;
        }
        addSelected(alternative, {
          role: `Alternative for ${entry.name} — ${role}`.slice(0, 240),
          reason: `Available substitute for unavailable ${entry.name}. ${reason}`.slice(0, 600),
          source: "alternative",
        });
      }
    }
    recordMissing(entry, role, reason);
  };

  // 1. Core native pipeline — the blueprint must be executable.
  for (const core of CORE_STAGE_CAPABILITIES) {
    const entry = byId.get(core.id);
    if (!entry) {
      throw new BlueprintResolutionError(
        `Core capability "${core.id}" is missing from the capability catalogue.`,
      );
    }
    if (!entry.availability.available) {
      throw new BlueprintResolutionError(
        `Core capability "${core.id}" is unavailable: ${entry.availability.reason || "not available"}. A native production cannot be planned until it is restored.`,
      );
    }
    addSelected(entry, {
      role: core.role,
      reason: "Required for an executable native production.",
      source: "core",
    });
  }
  const nativeWorkflow = byId.get("workflow.native-production");
  if (!nativeWorkflow || !nativeWorkflow.availability.available) {
    throw new BlueprintResolutionError(
      "The native production workflow is unavailable; no executable workflow can be planned.",
    );
  }

  // 2. Workflow analysis (requested workflow may be unavailable → missing + native alternative).
  const requestedWorkflowIds: string[] = [];
  if (decision.workflowId) requestedWorkflowIds.push(decision.workflowId);
  for (const request of requestedCapabilities) {
    if (byId.get(request.id)?.type === "workflow") requestedWorkflowIds.push(request.id);
  }
  let workflowEntry: CatalogueEntry | null = null;
  for (const workflowId of [...new Set(requestedWorkflowIds)]) {
    const workflow = byId.get(workflowId);
    if (!workflow || workflow.type !== "workflow") {
      if (workflowId !== decision.workflowId) {
        unsupportedRequests.push({ entryId: workflowId, role: "Execution workflow" });
      } else {
        notes.push(
          `Requested workflow "${workflowId}" is not in the catalogue; using the native production workflow.`,
        );
      }
      continue;
    }
    if (workflow.availability.available) {
      workflowEntry = workflowEntry ?? workflow;
      addSelected(workflow, {
        role: "Execution workflow",
        reason: "Selected workflow for this intent.",
        source: "requested",
      });
    } else {
      handleUnavailable(
        workflow,
        "Execution workflow",
        "The intent calls for this workflow, but it is unavailable.",
        true,
      );
    }
  }
  if (!workflowEntry) {
    const selectedWorkflow = [...selection.keys()]
      .map((id) => byId.get(id))
      .find(
        (entry): entry is CatalogueEntry =>
          entry?.type === "workflow" && entry.availability.available,
      );
    workflowEntry = selectedWorkflow ?? nativeWorkflow;
    addSelected(workflowEntry, {
      role: "Execution workflow",
      reason: "Executable workflow for the selected capabilities.",
      source: selectedWorkflow ? "alternative" : "core",
    });
  }
  if (!workflowEntry || !workflowEntry.availability.available) {
    throw new BlueprintResolutionError("No available execution workflow could be selected.");
  }

  // 3. Requested capabilities (tools/engines; skills handled separately).
  for (const request of requestedCapabilities) {
    const entry = byId.get(request.id);
    if (!entry) {
      unsupportedRequests.push({ entryId: request.id, role: request.role.slice(0, 200) });
      continue;
    }
    if (entry.type === "workflow") continue;
    if (entry.type === "model") {
      notes.push(
        `Model "${entry.id}" was listed as a capability; models are bound through the model list.`,
      );
      continue;
    }
    if (entry.type === "skill") {
      if (entry.availability.available) {
        addSelected(entry, {
          role: request.role,
          reason: request.reason || "Selected by the AI Director from the Skill Library.",
          source: "requested",
        });
      } else {
        handleUnavailable(
          entry,
          request.role,
          request.reason || "Requested by the AI Director.",
          false,
        );
      }
      continue;
    }
    if (entry.availability.available) {
      addSelected(entry, {
        role: request.role,
        reason: request.reason || "Required by the creative intent.",
        source: "requested",
      });
    } else {
      handleUnavailable(
        entry,
        request.role,
        request.reason || "Required by the creative intent.",
        true,
      );
    }
  }

  // 4. Skills (available ones are selected; unavailable ones are reported, never auto-replaced).
  for (const skillId of [...new Set(decision.skillIds)]) {
    const entry = byId.get(skillId);
    if (!entry || entry.type !== "skill") {
      if (skillId.startsWith("skill:")) notes.push(`Skill "${skillId}" is not in the catalogue.`);
      else unsupportedRequests.push({ entryId: skillId, role: "Creative guidance" });
      continue;
    }
    if (entry.availability.available) {
      addSelected(entry, {
        role: "Creative guidance",
        reason: "Selected skill guidance for this intent.",
        source: "requested",
      });
    } else {
      handleUnavailable(
        entry,
        "Creative guidance",
        "Selected skill guidance for this intent.",
        false,
      );
    }
  }

  // 5. Completeness rules for an executable production: a narration mode
  // needs audio.narration, hero layouts need scene stills when image
  // generation is available, and a kinetic/cinematic motion profile needs
  // motion.2d. Added as dependencies (with an audit note), never as if the
  // Director had requested them.
  const completenessRules: Array<{ id: string; role: string; reason: string; needed: boolean }> = [
    {
      id: "audio.narration",
      role: "Narration (required by narration mode)",
      reason: `Narration mode "${decision.creativeDirection.narrationMode}" needs audio.narration.`,
      needed: true,
    },
    {
      id: "image.generate",
      role: "Scene visuals",
      reason:
        "A hero-layout production needs scene stills; image.generate added for visual coverage.",
      needed: decision.creativeDirection.layout === "hero",
    },
    {
      id: "motion.2d",
      role: "2D motion presets",
      reason: `Motion profile "${decision.creativeDirection.motionProfile}" needs motion.2d.`,
      needed: decision.creativeDirection.motionProfile !== "minimal",
    },
  ];
  for (const rule of completenessRules) {
    if (!rule.needed || selection.has(rule.id)) continue;
    const entry = byId.get(rule.id);
    if (!entry || !entry.availability.available) continue;
    addSelected(entry, { role: rule.role, reason: rule.reason, source: "dependency" });
    notes.push(`Completeness: ${rule.id} added — ${rule.reason}`);
  }

  // 6. Dependency closure.
  let changed = true;
  let guard = 0;
  while (changed && guard < 50) {
    guard += 1;
    changed = false;
    for (const entryId of [...selection.keys()]) {
      const entry = byId.get(entryId);
      if (!entry) continue;
      for (const dependencyId of entry.dependencies) {
        if (selection.has(dependencyId)) continue;
        const dependency = byId.get(dependencyId);
        if (!dependency) {
          notes.push(`Dependency "${dependencyId}" of "${entryId}" is not in the catalogue.`);
          continue;
        }
        if (dependency.availability.available) {
          addSelected(dependency, {
            role: `Required by ${entry.name}`,
            reason: `Dependency of ${entry.id}.`,
            source: "dependency",
          });
          changed = true;
        } else {
          const before = selection.size;
          handleUnavailable(
            dependency,
            `Required by ${entry.name}`,
            `Dependency of ${entry.id} is unavailable.`,
            true,
          );
          if (selection.size !== before) changed = true;
        }
      }
    }
  }

  // 7. Model bindings.
  const modelsByRole = new Map<BlueprintModelRole, CatalogueEntry[]>();
  for (const role of BLUEPRINT_MODEL_ROLES) {
    modelsByRole.set(
      role,
      input.catalogue.filter(
        (entry) =>
          entry.type === "model" &&
          entry.metadata.role === role &&
          entry.availability.available &&
          !isTestProviderReference({
            provider: String(entry.metadata.provider ?? ""),
            model: String(entry.metadata.model ?? ""),
            entryId: entry.id,
            connectionId:
              typeof entry.metadata.connectionId === "string" ? entry.metadata.connectionId : null,
          }),
      ),
    );
  }
  const preferredByRole = new Map<BlueprintModelRole, string>();
  for (const model of decision.models) {
    if (!preferredByRole.has(model.role)) preferredByRole.set(model.role, model.entryId);
  }
  const bindings: BlueprintModelBinding[] = [];
  const neededRoles: BlueprintModelRole[] = ["planning"];
  if (selection.has("image.generate")) neededRoles.push("image");
  if (selection.has("audio.narration")) neededRoles.push("voice");

  for (const role of neededRoles) {
    const candidates = modelsByRole.get(role) ?? [];
    if (candidates.length === 0) {
      throw new BlueprintResolutionError(
        `No available ${role} model is present in the catalogue; the selected capabilities cannot be executed until a ${role} model is connected.`,
      );
    }
    const preferredId = preferredByRole.get(role);
    const preferredEntry = preferredId ? byId.get(preferredId) : undefined;
    // Only production-grade candidates (already filtered above) may be bound.
    const preferredCandidate =
      preferredEntry && candidates.some((candidate) => candidate.id === preferredEntry.id)
        ? preferredEntry
        : undefined;
    let chosen: CatalogueEntry | undefined;
    if (preferredCandidate) {
      chosen = preferredCandidate;
      addSelected(chosen, {
        role: `${role} model`,
        reason: "Selected by the AI Director from the available API Hub models.",
        source: "requested",
      });
    } else {
      chosen = candidates[0]!;
      addSelected(chosen, {
        role: `${role} model`,
        reason:
          preferredId && preferredEntry
            ? `Available alternative for unavailable model "${preferredId}".`
            : "Default available model bound for this role.",
        source: "dependency",
      });
      if (
        preferredEntry &&
        preferredEntry.type === "model" &&
        preferredEntry.metadata.role === role &&
        !isTestProviderReference({
          provider: String(preferredEntry.metadata.provider ?? ""),
          model: String(preferredEntry.metadata.model ?? ""),
          entryId: preferredEntry.id,
          connectionId:
            typeof preferredEntry.metadata.connectionId === "string"
              ? preferredEntry.metadata.connectionId
              : null,
        })
      ) {
        if (!missing.some((item) => item.entryId === preferredEntry.id)) {
          missing.push({
            entryId: preferredEntry.id,
            name: preferredEntry.name,
            type: preferredEntry.type,
            role: `${role} model`,
            reason: "Selected by the AI Director.",
            unavailableReason: (
              preferredEntry.availability.reason || "Model unavailable at plan time."
            ).slice(0, 600),
            alternatives: candidates.map((candidate) => ({
              entryId: candidate.id,
              name: candidate.name,
              type: candidate.type,
              available: true,
              reason: candidate.availability.reason ?? "",
              selected: candidate.id === chosen!.id,
            })),
          });
        }
      } else if (preferredId) {
        notes.push(
          `Requested ${role} model "${preferredId}" is unavailable or not a ${role} model; bound "${chosen.id}" instead.`,
        );
      }
    }
    bindings.push({
      role,
      entryId: chosen.id,
      provider: String(chosen.metadata.provider ?? ""),
      model: String(chosen.metadata.model ?? ""),
      connectionId:
        typeof chosen.metadata.connectionId === "string" ? chosen.metadata.connectionId : null,
      productionGrade: !isTestProviderReference({
        provider: String(chosen.metadata.provider ?? ""),
        model: String(chosen.metadata.model ?? ""),
        entryId: chosen.id,
        connectionId:
          typeof chosen.metadata.connectionId === "string" ? chosen.metadata.connectionId : null,
      }),
      available: true,
      reason: "",
    });
  }

  // Compatible provider/model fallbacks per role, as identified for this
  // blueprint (all other available models of the same role). The capability
  // handlers may only try these alternatives when a provider fails.
  const fallbacks = neededRoles.map((role) => {
    const chosen = bindings.find((binding) => binding.role === role);
    const candidates = modelsByRole.get(role) ?? [];
    const chosenProvider = chosen?.provider ?? "";
    const compatible = candidates
      .filter((candidate) => candidate.id !== chosen?.entryId)
      .filter(
        (candidate) =>
          !isTestProviderReference({
            provider: String(candidate.metadata.provider ?? ""),
            model: String(candidate.metadata.model ?? ""),
            entryId: candidate.id,
            connectionId:
              typeof candidate.metadata.connectionId === "string"
                ? candidate.metadata.connectionId
                : null,
          }),
      )
      .map((candidate, index) => ({ candidate, index }))
      // Prefer alternatives from a different provider first so a provider-wide
      // outage has a cross-provider fallback even when the option list is capped.
      .sort((left, right) => {
        const leftCross = String(left.candidate.metadata.provider ?? "") !== chosenProvider ? 0 : 1;
        const rightCross =
          String(right.candidate.metadata.provider ?? "") !== chosenProvider ? 0 : 1;
        return leftCross - rightCross || left.index - right.index;
      })
      .map(({ candidate }) => candidate);
    return {
      role,
      options: compatible.slice(0, 6).map((candidate) => ({
        entryId: candidate.id,
        provider: String(candidate.metadata.provider ?? ""),
        model: String(candidate.metadata.model ?? ""),
        connectionId:
          typeof candidate.metadata.connectionId === "string"
            ? candidate.metadata.connectionId
            : null,
        productionGrade: !isTestProviderReference({
          provider: String(candidate.metadata.provider ?? ""),
          model: String(candidate.metadata.model ?? ""),
          entryId: candidate.id,
          connectionId:
            typeof candidate.metadata.connectionId === "string"
              ? candidate.metadata.connectionId
              : null,
        }),
      })),
    };
  });

  // 8. Stage plan (P0 stage vocabulary) and execution inputs.
  const imageBinding = bindings.find((binding) => binding.role === "image");
  const voiceBinding = bindings.find((binding) => binding.role === "voice");
  const narrationRole =
    decision.creativeDirection.narrationMode === "dialogue" ? "dialogue" : "voiceover";
  const hasAssets = selection.has("image.generate");
  const hasNarration = selection.has("audio.narration");
  const editingInput: Record<string, unknown> = {
    motionProfile: decision.creativeDirection.motionProfile,
    layout: decision.creativeDirection.layout,
    narrationMode: decision.creativeDirection.narrationMode,
  };
  const stagePlan: ProductionBlueprint["stagePlan"] = [];
  const pushStage = (
    key: string,
    type: ProductionBlueprint["stagePlan"][number]["type"],
    title: string,
    capability: string,
    dependsOn: string[],
    required: boolean,
    input: Record<string, unknown>,
  ) => {
    stagePlan.push({ key, type, title, capability, dependsOn, required, maxAttempts: 2, input });
  };
  pushStage("creative_brief", "creative_brief", "Creative brief", "brief.compile", [], true, {});
  pushStage("script", "script", "Script", "script.compile", ["creative_brief"], true, {});
  pushStage("storyboard", "storyboard", "Storyboard", "storyboard.compile", ["script"], true, {});
  pushStage(
    "editing",
    "editing",
    "Editing",
    "composition.assemble",
    ["storyboard"],
    true,
    editingInput,
  );
  if (hasAssets) {
    pushStage("assets", "assets", "Scene images", "image.generate", ["editing"], false, {
      ...(imageBinding
        ? {
            provider: imageBinding.provider,
            model: imageBinding.model,
            ...(imageBinding.connectionId ? { connectionId: imageBinding.connectionId } : {}),
          }
        : {}),
    });
  }
  if (hasNarration) {
    pushStage("narration", "narration", "Narration", "audio.narration", ["editing"], false, {
      ...(voiceBinding
        ? {
            connectionId: voiceBinding.connectionId ?? "",
            provider: voiceBinding.provider,
            modelId: voiceBinding.model,
            role: narrationRole,
          }
        : {}),
    });
  }
  // Wave 1 browser scene engines: split the storyboard's scene slots across
  // the selected production-grade engines. When image generation is also
  // selected and there is room, reserve one scene for a generated still so a
  // production can visibly mix a browser engine with an image-led scene.
  const sceneEngineIds = [...selection.keys()].filter((id) =>
    (SCENE_ENGINE_IDS as readonly string[]).includes(id),
  );
  const sceneStageKeys: string[] = [];
  if (sceneEngineIds.length > 0) {
    const sceneCount = Math.max(1, decision.sceneCount);
    const reserveImage = hasAssets && sceneCount >= sceneEngineIds.length + 1;
    const coverable = Math.max(0, sceneCount - (reserveImage ? 1 : 0));
    const activeEngines = sceneEngineIds.slice(0, Math.min(sceneEngineIds.length, coverable));
    for (const engineId of sceneEngineIds) {
      if (!activeEngines.includes(engineId)) {
        selection.delete(engineId);
        notes.push(
          `Scene engine "${engineId}" was not assigned a scene (${sceneCount} scenes, ${activeEngines.length} browser engine(s) active).`,
        );
      }
    }
    const base = activeEngines.length > 0 ? Math.floor(coverable / activeEngines.length) : 0;
    const remainder = activeEngines.length > 0 ? coverable % activeEngines.length : 0;
    let cursor = 0;
    activeEngines.forEach((engineId, index) => {
      const count = base + (index < remainder ? 1 : 0);
      if (count <= 0) return;
      const sceneIndexes = Array.from({ length: count }, (_, offset) => cursor + offset);
      cursor += count;
      const key = index === 0 ? "scene_production" : `scene_production_${index + 1}`;
      const label = SCENE_ENGINE_LABELS[engineId as SceneEngineId] ?? engineId;
      pushStage(
        key,
        "scene_production",
        label,
        engineId,
        ["editing", ...(hasAssets ? ["assets"] : []), ...(hasNarration ? ["narration"] : [])],
        false,
        {
          engine: engineId,
          mode: "scene_clips",
          engineIndex: index,
          engineCount: activeEngines.length,
          reserveSceneForImages: reserveImage,
          plannedSceneIndexes: sceneIndexes,
        },
      );
      sceneStageKeys.push(key);
    });
  }
  pushStage(
    "render",
    "render",
    "Rendering",
    "video.render",
    [
      "editing",
      ...(hasAssets ? ["assets"] : []),
      ...(hasNarration ? ["narration"] : []),
      ...sceneStageKeys,
    ],
    true,
    {},
  );
  pushStage("quality_check", "quality_check", "Quality checks", "qa.verify", ["render"], true, {});
  pushStage(
    "delivery",
    "delivery",
    "Delivery package",
    "delivery.package",
    ["quality_check"],
    true,
    {},
  );
  // Batch 1 optional agent/tool sidecars: selected only when the Director
  // requests them; they run after delivery so an auxiliary enrichment task
  // never blocks the core video pipeline (their failures are soft).
  const sidecarStages: Array<{ capability: string; key: string; title: string }> = [
    { capability: "hermes.execute", key: "hermes_task", title: "Hermes autonomous task" },
    {
      capability: "cli-anything.execute",
      key: "app_automation",
      title: "CLI-Anything application automation",
    },
    { capability: "baku.render", key: "baku_scene", title: "Baku 3D scene" },
    {
      capability: "rigby2d.animate",
      key: "character_animation",
      title: "Rigby2D character animation",
    },
  ];
  for (const sidecar of sidecarStages) {
    if (!selection.has(sidecar.capability)) continue;
    pushStage(sidecar.key, "research", sidecar.title, sidecar.capability, ["delivery"], false, {});
    notes.push(
      `Optional enrichment stage "${sidecar.title}" runs after delivery; it is not required for the final video and its failure is recorded in stage output without aborting the core pipeline.`,
    );
  }

  // 9. Cost estimate from configured prices only.
  const cost = estimateBlueprintCost({
    sceneCount: decision.sceneCount,
    durationSeconds: format.durationSeconds,
    hasImages: hasAssets,
    hasNarration,
    bindings: bindings.map((binding) => {
      const entry = byId.get(binding.entryId);
      return {
        role: binding.role,
        entryId: binding.entryId,
        provider: binding.provider,
        model: binding.model,
        pricing: entry?.pricing ?? {
          status: "unknown",
          unit: null,
          inputPerMillionUsd: null,
          outputPerMillionUsd: null,
          notes: "",
        },
      };
    }),
  });

  // 10. Selection snapshot (workflow, engines/tools, skills, models).
  const capabilities: BlueprintSelection[] = [];
  for (const [entryId, meta] of selection) {
    const entry = byId.get(entryId);
    if (!entry) continue;
    capabilities.push({
      entryId: entry.id,
      name: entry.name,
      type: entry.type,
      kind: entry.kind,
      role: meta.role,
      reason: meta.reason,
      source: meta.source,
      availability: {
        available: entry.availability.available,
        reason: entry.availability.reason ?? "",
        providers: entry.availability.providers ?? [],
        source: entry.availability.source,
      },
      licensing: entry.licensing,
      hosting: entry.hosting,
      pricing: entry.pricing,
    });
  }

  // Refresh missing alternative selected flags now that selection is final.
  for (const requirement of missing) {
    requirement.alternatives = requirement.alternatives.map((alternative) => ({
      ...alternative,
      selected: selection.has(alternative.entryId),
    }));
  }

  return productionBlueprintSchema.parse({
    schemaVersion: 1,
    title: decision.title,
    summary: decision.summary,
    intent: input.intent,
    format,
    workflow: { entryId: workflowEntry.id, name: workflowEntry.name },
    stagePlan,
    capabilities,
    models: bindings,
    fallbacks,
    missingRequirements: missing,
    creativeDirection: decision.creativeDirection,
    estimatedCost: cost,
    assumptions: [...decision.assumptions, ...cost.assumptions].slice(0, 16),
    unsupportedRequests,
    director: {
      mode: "ai" as const,
      model: input.director.model,
      llm: input.director.llm,
      usage: input.director.usage,
      costUsd: input.director.costUsd,
      notes: notes.slice(0, 20).map((note) => note.slice(0, 500)),
    },
    notes: notes.slice(0, 16).map((note) => note.slice(0, 500)),
  });
}
