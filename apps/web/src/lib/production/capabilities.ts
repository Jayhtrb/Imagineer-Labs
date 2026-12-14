import "server-only";

import {
  CapabilityError,
  CapabilityRegistry,
  channelProfileContentSchema,
  isTestProviderReference,
  resolveStoryboardIds,
  sceneDurationSeconds,
  storyboardSchema,
  type Capability,
  type CapabilityAvailability,
  type CapabilityAvailabilityContext,
  type CapabilityContext,
  type CapabilityResult,
  type ChannelProfileContent,
  type Deliverable,
  type ProductionModelFallback,
  type ProductionRunRecord,
  type Storyboard,
  type StoryboardScene,
  type UsageRecord,
} from "@imagineer/production";
import type { AspectRatio, ImageProviderId } from "@imagineer/images";
import { getCompositionDuration } from "@imagineer/video-core";
import { listModelOptions } from "@/lib/director/service";
import {
  createCompositionFromSpec,
  getComposition,
  requestRender,
  type DB,
} from "@/lib/video/service";
import {
  generateCandidates,
  listImageModels,
  proposeCustom,
  reviewCandidate,
} from "@/lib/visual-assets/service";
import { insertImageIntoScene } from "@/lib/visual-assets/studio";
import {
  createSegment,
  generateSegment,
  listVoiceConnections,
  listVoices,
  placeSegmentOnTimeline,
} from "@/lib/voice/service";
import { ensureProductionAsset } from "./assets";
import { enforceDurationCompliance } from "./duration";
import { resolveDurationPolicy, evaluateDuration } from "./duration-policy";
import { completeChat } from "./llm";
import { estimateUsageCost } from "./pricing";

/**
 * Capability implementations. Each one wraps an existing engine/service — the
 * AI Director discovers capabilities and the orchestrator invokes them; the
 * engines themselves are not rebuilt here. Capabilities that have no working
 * engine today are registered as explicitly UNAVAILABLE with a reason.
 */

type AvailabilityCheck = (
  workspaceId: string,
  context?: CapabilityAvailabilityContext,
) => Promise<CapabilityAvailability>;
type Executor = (context: CapabilityContext) => Promise<CapabilityResult>;

function capability(input: {
  id: string;
  name: string;
  description: string;
  kind: Capability["descriptor"]["kind"];
  providers?: string[];
  availability: AvailabilityCheck;
  execute: Executor;
  budget?: Capability["budget"];
}): Capability {
  return {
    descriptor: {
      id: input.id,
      name: input.name,
      description: input.description,
      kind: input.kind,
      providers: input.providers ?? [],
    },
    availability: async (context) => input.availability(context.workspaceId, context),
    execute: input.execute,
    // Local engines are free unless a capability overrides the policy.
    budget: input.budget ?? { estimate: () => ({ costUsd: 0 }) },
  };
}

/**
 * Only an explicit per-run opt-in may accept mock/test provider output. Test
 * providers are otherwise excluded from availability, candidate selection and
 * fallbacks; the engine additionally blocks any test-provider result as a
 * safety net and records it.
 */
function testProvidersAllowed(run: ProductionRunRecord): boolean {
  return run.brief.allowTestProviders === true;
}

function productionGradeReference(reference: {
  provider?: string | null;
  model?: string | null;
  entryId?: string | null;
  connectionId?: string | null;
}): boolean {
  return !isTestProviderReference(reference);
}

/**
 * Fallback options the blueprint identified for a role. `null` means the run
 * predates blueprint fallback policies (legacy plans) — those keep their
 * existing provider-default behaviour. An empty array means the blueprint
 * explicitly identified no compatible alternatives.
 */
function fallbackOptionsFor(
  run: ProductionRunRecord,
  role: "planning" | "image" | "voice",
): ProductionModelFallback["options"] | null {
  const fallbacks = run.plan?.fallbacks;
  if (!fallbacks || fallbacks.length === 0) return null;
  const entry = fallbacks.find((item) => item.role === role);
  if (!entry) return null;
  return entry.options;
}

function unavailableCapability(input: {
  id: string;
  name: string;
  description: string;
  kind: Capability["descriptor"]["kind"];
  providers?: string[];
  reason: string;
}): Capability {
  return capability({
    id: input.id,
    name: input.name,
    description: input.description,
    kind: input.kind,
    providers: input.providers ?? [],
    availability: async () => ({
      available: false,
      reason: input.reason,
      providers: input.providers ?? [],
    }),
    execute: async () => {
      throw new CapabilityError(input.reason, false, "unavailable");
    },
  });
}

function local(): CapabilityAvailability {
  return { available: true, providers: [] };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function loadProfileContent(
  db: DB,
  run: Pick<ProductionRunRecord, "workspaceId" | "channelProfileId">,
): Promise<ChannelProfileContent | null> {
  if (!run.channelProfileId) return null;
  const { data } = await db
    .from("channel_profiles")
    .select("content")
    .eq("id", run.channelProfileId)
    .maybeSingle();
  if (!data) return null;
  const parsed = channelProfileContentSchema.safeParse(data.content);
  return parsed.success ? parsed.data : null;
}

function requireStoryboard(run: ProductionRunRecord): Storyboard {
  if (!run.storyboard) {
    throw new CapabilityError(
      "The storyboard has not been created yet.",
      false,
      "missing_storyboard",
    );
  }
  return run.storyboard;
}

function requireComposition(context: CapabilityContext): string {
  const compositionId = textOf(context.stageOutputs.editing?.compositionId);
  if (!compositionId) {
    throw new CapabilityError(
      "The composition has not been assembled yet.",
      false,
      "missing_composition",
    );
  }
  return compositionId;
}

// ─── Local deterministic capabilities ──────────────────────────────────────

function briefCompileCapability(db: DB): Capability {
  return capability({
    id: "brief.compile",
    name: "Brief compiler",
    description:
      "Combines the user brief with channel identity, visual rules and narration preferences into one validated brief document.",
    kind: "text",
    availability: async () => local(),
    execute: async ({ run }) => {
      const profile = await loadProfileContent(db, run);
      const nameRow = run.channelProfileId
        ? await db
            .from("channel_profiles")
            .select("name, version")
            .eq("id", run.channelProfileId)
            .maybeSingle()
        : null;
      const briefDocument = {
        topic: run.brief.topic,
        creativeBrief: run.brief.creativeBrief ?? "",
        audience: run.brief.audience ?? profile?.audience ?? "",
        tone: run.brief.tone ?? profile?.tone ?? "",
        language: run.brief.language ?? profile?.language ?? "en",
        format: {
          platform: run.brief.platform,
          aspectRatio: run.brief.aspectRatio,
          durationSeconds: run.brief.durationSeconds,
        },
        channel: profile
          ? {
              name: nameRow?.data?.name ?? null,
              version: nameRow?.data?.version ?? run.channelProfileVersion,
              identity: profile.identity,
              visualStyle: profile.visualStyle,
              narration: {
                enabled: profile.narration.enabled,
                pace: profile.narration.pace,
                notes: profile.narration.notes,
              },
              rules: profile.rules,
              recurringAssets: profile.recurringAssets,
            }
          : null,
        conditions: {
          includeImages: run.brief.includeImages,
          includeNarration: run.brief.includeNarration,
          includeResearch: run.brief.includeResearch,
          includeSceneProduction: run.brief.includeSceneProduction,
        },
        autopilot: run.brief.autopilot,
        humanReviewRequired: true,
      };
      return { status: "succeeded", output: { briefDocument } };
    },
  });
}

function scriptCompileCapability(): Capability {
  return capability({
    id: "script.compile",
    name: "Script compiler",
    description:
      "Compiles the storyboard narration into a formatted shooting script with timing estimates.",
    kind: "text",
    availability: async () => local(),
    execute: async ({ run }) => {
      const storyboard = requireStoryboard(run);
      const sections = storyboard.scenes.map((scene, index) => {
        const narration = scene.shots
          .map((shot) => shot.narration.trim())
          .filter(Boolean)
          .join(" ");
        return `SCENE ${index + 1} — ${scene.title}\n${narration || "(no narration)"}`;
      });
      const script = sections.join("\n\n");
      const wordCount = script.split(/\s+/).filter(Boolean).length;
      return {
        status: "succeeded",
        output: {
          script,
          wordCount,
          estimatedNarrationSeconds: Math.round((wordCount / 2.5) * 10) / 10,
          sceneCount: storyboard.scenes.length,
        },
      };
    },
  });
}

function storyboardCompileCapability(): Capability {
  return capability({
    id: "storyboard.compile",
    name: "Storyboard compiler",
    description:
      "Validates and normalizes scenes, shots, timing and transitions into the shared shot schema.",
    kind: "text",
    availability: async () => local(),
    execute: async ({ run }) => {
      if (!run.storyboard) {
        throw new CapabilityError(
          "The storyboard has not been created yet.",
          false,
          "missing_storyboard",
        );
      }
      const parsed = storyboardSchema.parse(resolveStoryboardIds(run.storyboard));
      return {
        status: "succeeded",
        output: {
          storyboard: parsed,
          totalDurationSeconds: parsed.totalDurationSeconds,
          sceneCount: parsed.scenes.length,
          shotCount: parsed.scenes.reduce((sum, scene) => sum + scene.shots.length, 0),
        },
      };
    },
  });
}

function compositionAssembleCapability(db: DB): Capability {
  const COLOR =
    /^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)|transparent)$/;
  const pickColor = (value: string | undefined, fallback: string) =>
    value && COLOR.test(value.trim()) ? value.trim() : fallback;

  return capability({
    id: "composition.assemble",
    name: "Composition assembler",
    description:
      "Builds a validated video composition (scenes, headline layers, transitions, subtitles) from the storyboard using the existing Video Core model.",
    kind: "render",
    availability: async () => local(),
    execute: async ({ run, log, input }) => {
      const storyboard = requireStoryboard(run);
      const format = run.plan?.format ?? {
        platform: run.brief.platform,
        aspectRatio: run.brief.aspectRatio,
        width:
          run.brief.aspectRatio === "9:16"
            ? 1080
            : run.brief.aspectRatio === "1:1"
              ? 1080
              : run.brief.aspectRatio === "4:5"
                ? 1080
                : 1920,
        height:
          run.brief.aspectRatio === "9:16"
            ? 1920
            : run.brief.aspectRatio === "1:1"
              ? 1080
              : run.brief.aspectRatio === "4:5"
                ? 1350
                : 1080,
        fps: 30,
        durationSeconds: run.brief.durationSeconds,
      };
      const profile = await loadProfileContent(db, run);
      const palette = profile?.visualStyle.palette ?? [];
      const background = pickColor(palette[0], "#0b1220");
      const accent = pickColor(palette[1], "#ff5a36");
      const { width, height, fps } = format;
      const headlineSize = Math.round(Math.min(width, height) * 0.06);
      const kickerSize = Math.max(18, Math.round(headlineSize * 0.42));
      const motionProfile =
        textOf(input.motionProfile) === "kinetic"
          ? "kinetic"
          : textOf(input.motionProfile) === "cinematic"
            ? "cinematic"
            : "minimal";
      const layout = textOf(input.layout) === "diagram" ? "diagram" : "hero";
      const headlineEnter =
        motionProfile === "kinetic"
          ? {
              type: "pop",
              durationInFrames: Math.min(18, Math.round(fps * 0.6)),
              easing: "easeOutBack",
              distance: 0,
            }
          : motionProfile === "cinematic"
            ? {
                type: "fade",
                durationInFrames: Math.min(24, Math.round(fps * 0.8)),
                easing: "easeOut",
              }
            : {
                type: "slideUp",
                durationInFrames: Math.min(18, Math.round(fps * 0.6)),
                easing: "easeOut",
                distance: Math.round(height * 0.05),
              };
      const accentEnter =
        motionProfile === "kinetic"
          ? {
              type: "zoom",
              durationInFrames: Math.min(14, Math.round(fps * 0.45)),
              easing: "easeOut",
            }
          : { type: "fade", durationInFrames: Math.min(12, Math.round(fps * 0.4)) };
      const kickerEnter =
        motionProfile === "kinetic"
          ? {
              type: "slideDown",
              durationInFrames: Math.min(14, Math.round(fps * 0.45)),
              easing: "easeOut",
            }
          : { type: "fade", durationInFrames: Math.min(12, Math.round(fps * 0.4)) };

      // Native diagram layout: numbered step boxes + connectors + labels drawn
      // with Video Core shapes/text, from the shot's diagram steps.
      const buildDiagramLayers = (
        sceneTitle: string,
        diagram: { title: string; steps: Array<{ label: string; detail: string }> },
      ): Array<Record<string, unknown>> => {
        const layers: Array<Record<string, unknown>> = [];
        const steps = diagram.steps.slice(0, 6);
        const top = height * 0.2;
        const bottom = height * 0.9;
        const rowH = Math.min(height * 0.11, (bottom - top) / Math.max(1, steps.length));
        const boxH = rowH * 0.72;
        const boxW = width * 0.64;
        const boxX = width / 2;
        const badgeR = boxH * 0.3;
        const badgeX = boxX - boxW / 2 + boxH * 0.62;
        const labelX = badgeX + badgeR * 1.7;
        const labelSize = Math.max(16, Math.round(boxH * 0.4));
        layers.push({
          id: "diagram-title",
          name: "Diagram title",
          type: "text",
          text: (diagram.title || sceneTitle).toUpperCase().slice(0, 90),
          x: width / 2,
          y: height * 0.11,
          fontSize: Math.round(kickerSize * 1.35),
          fontWeight: 800,
          fill: "#ffffff",
          align: "middle",
          letterSpacing: 3,
          enter: { type: "fade", durationInFrames: Math.min(14, Math.round(fps * 0.35)) },
        });
        steps.forEach((step, i) => {
          const y = top + rowH * i + rowH / 2;
          const delay = Math.min(18, Math.round(i * fps * 0.15));
          layers.push({
            id: `diagram-box-${i + 1}`,
            name: `Diagram step ${i + 1}`,
            type: "shape",
            shape: "rect",
            x: boxX,
            y,
            width: boxW,
            height: boxH,
            cornerRadius: Math.min(26, boxH * 0.28),
            fill: "rgba(255,255,255,0.08)",
            stroke: accent,
            strokeWidth: 2,
            from: delay,
            enter: {
              type: "slideUp",
              durationInFrames: Math.min(16, Math.round(fps * 0.45)),
              easing: "easeOut",
              distance: Math.round(height * 0.03),
            },
          });
          layers.push({
            id: `diagram-badge-${i + 1}`,
            name: `Step number ${i + 1}`,
            type: "shape",
            shape: "ellipse",
            x: badgeX,
            y,
            width: badgeR * 2,
            height: badgeR * 2,
            fill: accent,
            from: delay,
            enter: {
              type: "pop",
              durationInFrames: Math.min(14, Math.round(fps * 0.4)),
              easing: "easeOutBack",
              distance: 0,
            },
          });
          layers.push({
            id: `diagram-number-${i + 1}`,
            name: `Step number text ${i + 1}`,
            type: "text",
            text: String(i + 1),
            x: badgeX,
            y,
            fontSize: Math.round(badgeR * 1.1),
            fontWeight: 800,
            fill: "#ffffff",
            align: "middle",
            from: delay,
          });
          layers.push({
            id: `diagram-label-${i + 1}`,
            name: `Step text ${i + 1}`,
            type: "text",
            text: step.detail ? `${step.label}\n${step.detail}` : step.label,
            x: labelX,
            y: step.detail ? y - boxH * 0.05 : y,
            fontSize: step.detail ? Math.max(14, Math.round(labelSize * 0.86)) : labelSize,
            fontWeight: 700,
            fill: "#ffffff",
            align: "start",
            lineHeight: 1.15,
            from: delay,
            ...(motionProfile === "kinetic"
              ? { typewriterFrames: Math.min(24, Math.round(fps * 0.5)) }
              : {}),
          });
          if (i < steps.length - 1) {
            layers.push({
              id: `diagram-connector-${i + 1}`,
              name: `Diagram connector ${i + 1}`,
              type: "shape",
              shape: "rect",
              x: boxX,
              y: y + rowH / 2,
              width: 3,
              height: Math.max(4, rowH - boxH),
              fill: accent,
              from: delay,
              enter: { type: "fade", durationInFrames: Math.min(10, Math.round(fps * 0.3)) },
            });
          }
        });
        return layers;
      };

      const scenes = storyboard.scenes.map((scene, index) => {
        const shot = scene.shots[0];
        const durationSeconds = sceneDurationSeconds(scene);
        const frames = Math.max(1, Math.round(durationSeconds * fps));
        const headline = (shot?.onScreenText || scene.title).slice(0, 140);
        const showKicker = Boolean(shot?.onScreenText) && scene.title !== headline;
        const diagram = layout === "diagram" ? shot?.diagram : undefined;
        const layers: Array<Record<string, unknown>> = diagram
          ? buildDiagramLayers(scene.title, diagram)
          : [
              {
                id: "accent-bar",
                name: "Accent bar",
                type: "shape",
                shape: "rect",
                x: width / 2,
                y: height * 0.645,
                width: Math.round(Math.min(width, height) * 0.1),
                height: Math.max(4, Math.round(height * 0.007)),
                cornerRadius: 3,
                fill: accent,
                enter: accentEnter,
              },
              {
                id: "headline",
                name: "Headline",
                type: "text",
                text: headline,
                x: width / 2,
                y: height * 0.73,
                fontSize: headlineSize,
                fontWeight: 800,
                fill: "#ffffff",
                align: "middle",
                lineHeight: 1.1,
                shadow: { color: "rgba(0,0,0,0.55)", blur: 18, offsetY: 4 },
                enter: headlineEnter,
                ...(motionProfile === "kinetic"
                  ? { typewriterFrames: Math.min(20, Math.round(fps * 0.5)) }
                  : {}),
              },
            ];
        if (!diagram && showKicker) {
          layers.push({
            id: "kicker",
            name: "Scene title",
            type: "text",
            text: scene.title.toUpperCase().slice(0, 80),
            x: width / 2,
            y: height * 0.665,
            fontSize: kickerSize,
            fontWeight: 700,
            fill: accent,
            align: "middle",
            letterSpacing: 4,
            enter: kickerEnter,
          });
        }
        const transition = shot?.transitionIn ?? "fade";
        return {
          id: scene.id,
          name: scene.title.slice(0, 80),
          durationInFrames: frames,
          background,
          ...(index > 0 && transition !== "cut"
            ? {
                transitionIn: {
                  type: transition,
                  durationInFrames: Math.min(24, Math.round(fps * 0.5)),
                },
              }
            : {}),
          layers,
        };
      });

      const spec = {
        schemaVersion: 1,
        name: run.title.slice(0, 120),
        width,
        height,
        fps,
        background,
        scenes,
        assets: {},
        audio: [],
        subtitles: [],
        audioMix: {
          music: 1,
          voiceover: 1,
          dialogue: 1,
          sfx: 1,
          ducking: { enabled: true, musicLevel: 0.3, fadeFrames: 6 },
        },
        subtitleStyle: {
          burnIn: true,
          fontSize: Math.round(height * 0.035),
          color: "#ffffff",
          background: "rgba(11,12,15,0.72)",
          marginBottom: Math.round(height * 0.06),
        },
      };

      const compositionId = await createCompositionFromSpec(db, {
        workspaceId: run.workspaceId,
        projectId: run.projectId,
        spec,
        source: "director",
        summary: `Production run: ${run.title}`,
      });
      await log("Composition assembled.", { compositionId, scenes: scenes.length });
      return {
        status: "succeeded",
        output: {
          compositionId,
          width,
          height,
          fps,
          sceneCount: scenes.length,
          durationInFrames: scenes.reduce((sum, scene) => sum + scene.durationInFrames, 0),
          totalDurationSeconds: storyboard.totalDurationSeconds,
        },
      };
    },
  });
}

// ─── AI capabilities backed by existing services ───────────────────────────

function textGenerateCapability(db: DB): Capability {
  return capability({
    id: "text.generate",
    name: "Text generation",
    description:
      "Chat completion through the healthy LLM connections in the API Hub (planning, script and copy tasks).",
    kind: "text",
    budget: {
      estimate: (context) => {
        const prompt = textOf(context.input.prompt) ?? "";
        const maxTokens =
          typeof context.input.maxTokens === "number" && context.input.maxTokens > 0
            ? Math.round(context.input.maxTokens)
            : 1024;
        // Token estimate is a safe upper-ish bound for the prompt + completion;
        // the dollar amount depends on the provider/model pricing, which is not
        // verified here, so it stays unknown for cost-capped runs.
        return { costUsd: null, tokens: Math.ceil(prompt.length / 4) + maxTokens };
      },
    },
    availability: async (workspaceId, availabilityContext) => {
      const allowTest = availabilityContext?.run
        ? testProvidersAllowed(availabilityContext.run)
        : false;
      const options = (await listModelOptions(db, workspaceId)).filter(
        (option) =>
          option.status === "healthy" &&
          option.defaultModel &&
          (allowTest ||
            (option.connectionId !== "mock" &&
              productionGradeReference({
                provider: option.providerName,
                entryId: option.connectionId,
                connectionId: option.connectionId,
                model: option.defaultModel,
              }))),
      );
      if (options.length === 0) {
        return {
          available: false,
          reason: "No healthy production chat model is connected in the API Hub.",
          providers: [],
        };
      }
      return {
        available: true,
        providers: [...new Set(options.map((option) => option.providerName))],
      };
    },
    execute: async (context) => {
      const prompt = textOf(context.input.prompt);
      if (!prompt) {
        throw new CapabilityError("text.generate needs a prompt.", false, "invalid_input");
      }
      const system =
        textOf(context.input.system) ??
        "You are a concise, accurate assistant for a video production studio.";
      const { text, usage } = await completeChat(db, context.workspaceId, {
        task: "production.text",
        system,
        messages: [{ role: "user", content: prompt.slice(0, 12_000) }],
        ...(typeof context.input.temperature === "number"
          ? { temperature: context.input.temperature }
          : {}),
        ...(typeof context.input.maxTokens === "number"
          ? { maxTokens: context.input.maxTokens }
          : {}),
      });
      return {
        status: "succeeded",
        output: { text },
        provider: usage.provider,
        model: usage.model,
        usage: usage.usage,
      };
    },
  });
}

async function pickImageModel(
  db: DB,
  workspaceId: string,
  preferred?: { provider?: string | null; model?: string | null; connectionId?: string | null },
  allowTest = false,
) {
  const models = (await listImageModels(db, workspaceId)).filter(
    (model) =>
      model.live &&
      model.connectionId &&
      (allowTest ||
        productionGradeReference({
          provider: model.provider,
          model: model.id,
          connectionId: model.connectionId,
        })),
  );
  if (preferred?.connectionId && preferred?.model) {
    const exact = models.find(
      (model) =>
        model.connectionId === preferred.connectionId &&
        model.id === preferred.model &&
        (!preferred.provider || model.provider === preferred.provider),
    );
    if (exact) return exact;
  }
  if (preferred?.connectionId) {
    const byConnection = models.find((model) => model.connectionId === preferred.connectionId);
    if (byConnection) return byConnection;
  }
  if (preferred?.model) {
    const byModel = models.find(
      (model) =>
        model.id === preferred.model &&
        (!preferred.provider || model.provider === preferred.provider),
    );
    if (byModel) return byModel;
  }
  if (preferred?.provider) {
    const match = models.find((model) => model.provider === preferred.provider);
    if (match) return match;
  }
  return (
    models.find((model) => model.provider === "openai" && /gpt-image|dall-e/i.test(model.id)) ??
    models.find((model) => model.provider === "openai") ??
    models[0]
  );
}

async function imageAvailability(
  db: DB,
  workspaceId: string,
  allowTest = false,
): Promise<CapabilityAvailability> {
  const models = (await listImageModels(db, workspaceId)).filter(
    (model) =>
      model.live &&
      model.connectionId &&
      (allowTest ||
        productionGradeReference({
          provider: model.provider,
          model: model.id,
          connectionId: model.connectionId,
        })),
  );
  if (models.length === 0) {
    return {
      available: false,
      reason:
        "No live production-grade image model is connected in the API Hub (OpenAI or Gemini image model required; mock/test models are excluded).",
      providers: [],
    };
  }
  return {
    available: true,
    providers: [...new Set(models.map((model) => model.provider))],
  };
}

interface ImageCandidate {
  provider: ImageProviderId;
  id: string;
  connectionId: string;
}

/**
 * Builds the ordered image candidate list for the current scene: the stored
 * fallback (if already in use) or the blueprint primary, followed only by the
 * blueprint's production-grade compatible options (or all live production
 * models for legacy plans without fallback policies). Mock/test models are
 * excluded unless allowTestProviders was explicitly enabled on the run brief.
 */
async function resolveImageCandidates(
  db: DB,
  args: {
    run: ProductionRunRecord;
    workspaceId: string;
    input: Record<string, unknown>;
    previousOutput: Record<string, unknown> | null;
  },
): Promise<ImageCandidate[]> {
  const run = args.run;
  const previous = args.previousOutput ?? {};
  const storedModel = asRecord(previous.model);
  const allowTest = testProvidersAllowed(run);
  const liveModels = (await listImageModels(db, args.workspaceId)).filter(
    (model) =>
      model.live &&
      model.connectionId &&
      (allowTest ||
        productionGradeReference({
          provider: model.provider,
          model: model.id,
          connectionId: model.connectionId,
        })),
  );
  const candidates: ImageCandidate[] = [];
  const addCandidate = (preference: {
    provider?: string | null;
    model?: string | null;
    connectionId?: string | null;
  }): void => {
    let found: (typeof liveModels)[number] | undefined;
    if (preference.connectionId && preference.model) {
      found = liveModels.find(
        (model) =>
          model.connectionId === preference.connectionId &&
          model.id === preference.model &&
          (!preference.provider || model.provider === preference.provider),
      );
    }
    if (!found && preference.connectionId) {
      found = liveModels.find((model) => model.connectionId === preference.connectionId);
    }
    if (!found && preference.model) {
      found = liveModels.find(
        (model) =>
          model.id === preference.model &&
          (!preference.provider || model.provider === preference.provider),
      );
    }
    if (!found && preference.provider) {
      found = liveModels.find((model) => model.provider === preference.provider);
    }
    if (!found?.connectionId) return;
    if (
      !allowTest &&
      !productionGradeReference({
        provider: found.provider,
        model: found.id,
        connectionId: found.connectionId,
      })
    ) {
      return;
    }
    if (
      candidates.some((item) => item.connectionId === found!.connectionId && item.id === found!.id)
    ) {
      return;
    }
    candidates.push({
      provider: found.provider as ImageProviderId,
      id: found.id,
      connectionId: found.connectionId,
    });
  };

  const primaryPreferences = {
    provider: textOf(args.input.provider),
    model: textOf(args.input.model),
    connectionId: textOf(args.input.connectionId),
  };
  const hasExplicitPrimary = Boolean(
    primaryPreferences.provider || primaryPreferences.model || primaryPreferences.connectionId,
  );
  const blueprintFallbacks = fallbackOptionsFor(run, "image");

  if (previous.fallbackUsed === true && textOf(storedModel.connectionId)) {
    // A fallback model already succeeded for earlier scenes: prefer it, then
    // the blueprint's remaining compatible options.
    addCandidate({ connectionId: textOf(storedModel.connectionId) });
  } else if (hasExplicitPrimary) {
    addCandidate(primaryPreferences);
  } else {
    const picked = await pickImageModel(
      db,
      args.workspaceId,
      {
        provider: primaryPreferences.provider,
        model: primaryPreferences.model,
        connectionId: primaryPreferences.connectionId,
      },
      allowTest,
    );
    if (picked?.connectionId) {
      addCandidate({
        provider: picked.provider,
        model: picked.id,
        connectionId: picked.connectionId,
      });
    }
  }
  if (blueprintFallbacks) {
    for (const option of blueprintFallbacks) {
      if (!option.productionGrade && !allowTest) continue;
      if (
        !allowTest &&
        !productionGradeReference({
          provider: option.provider,
          model: option.model,
          entryId: option.entryId,
          connectionId: option.connectionId,
        })
      ) {
        continue;
      }
      addCandidate({
        provider: option.provider,
        model: option.model,
        connectionId: option.connectionId,
      });
    }
  } else {
    // Legacy/non-blueprint runs keep the provider-default fallback over live
    // production-grade models only.
    for (const model of liveModels) {
      addCandidate({ provider: model.provider, model: model.id, connectionId: model.connectionId });
    }
  }
  if (candidates.length === 0) {
    throw new CapabilityError(
      "No live production-grade image model is connected in the API Hub for this run.",
      false,
      "no_image_model",
    );
  }
  return candidates;
}

function imageGenerateCapability(db: DB): Capability {
  return capability({
    id: "image.generate",
    name: "Image generation",
    description:
      "Generates and approves one scene image at a time through the existing Visual Asset Studio, then places it in the composition. Uses the blueprint's compatible image-model fallbacks when a provider fails.",
    kind: "image",
    providers: ["openai", "gemini"],
    budget: {
      estimate: async (context) => {
        const storyboard = context.run.storyboard;
        const previous = asRecord(context.previousOutput);
        const images = Array.isArray(previous.images) ? previous.images.length : 0;
        const remaining = storyboard ? Math.max(0, storyboard.scenes.length - images) : 0;
        if (remaining === 0) return { costUsd: 0, images: 0 };
        // The preflight reserves the worst case across the primary and every
        // compatible fallback provider (each may be attempted once on failure).
        try {
          const candidates = await resolveImageCandidates(db, {
            run: context.run,
            workspaceId: context.workspaceId,
            input: context.input,
            previousOutput: context.previousOutput,
          });
          let worstCost = 0;
          let unknown = false;
          for (const candidate of candidates) {
            const cost = await estimateUsageCost(db, {
              provider: candidate.provider,
              model: candidate.id,
              unit: "images",
              input: 0,
              output: 1,
            });
            if (cost == null) {
              unknown = true;
              break;
            }
            worstCost += cost;
          }
          return { costUsd: unknown ? null : worstCost, images: 1 };
        } catch {
          return { costUsd: null, images: 1 };
        }
      },
    },
    availability: (workspaceId, availabilityContext) =>
      imageAvailability(
        db,
        workspaceId,
        availabilityContext?.run ? testProvidersAllowed(availabilityContext.run) : false,
      ),
    execute: async (context) => {
      const run = context.run;
      const storyboard = requireStoryboard(run);
      const compositionId = requireComposition(context);
      const previous = asRecord(context.previousOutput);
      const images = Array.isArray(previous.images)
        ? (previous.images as Array<Record<string, unknown>>)
        : [];
      const storedModel = asRecord(previous.model);
      const storedFallbacks = Array.isArray(previous.fallbacks)
        ? (previous.fallbacks as Array<Record<string, unknown>>)
        : [];

      const candidates = await resolveImageCandidates(db, {
        run,
        workspaceId: context.workspaceId,
        input: context.input,
        previousOutput: previous,
      });

      const nextScene = storyboard.scenes[images.length];
      if (!nextScene) {
        const preferred = candidates[0]!;
        const existingModel = textOf(storedModel.connectionId)
          ? {
              provider: (textOf(storedModel.provider) ?? preferred.provider) as ImageProviderId,
              id: textOf(storedModel.id) ?? textOf(storedModel.model) ?? preferred.id,
              connectionId: textOf(storedModel.connectionId) ?? preferred.connectionId,
            }
          : preferred;
        return {
          status: "succeeded",
          output: {
            ...previous,
            images,
            model: existingModel,
            totalScenes: storyboard.scenes.length,
          },
          provider: existingModel.provider,
          model: existingModel.id,
        };
      }

      const profile = await loadProfileContent(db, run);
      const prompt = buildImagePrompt(run, nextScene, profile);
      let selected: {
        model: ImageCandidate;
        generatedId: string;
        libraryAssetId: string;
        libraryAsset: {
          name: string | null;
          width: number | null;
          height: number | null;
          mimeType: string | null;
          byteSize: number | null;
        };
        index: number;
      } | null = null;
      let lastError: unknown = null;
      const fallbackRecords = [...storedFallbacks];

      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index]!;
        try {
          const proposal = await proposeCustom(db, {
            projectId: run.projectId,
            prompt,
            negativePrompt:
              "text, captions, subtitles, watermark, logo, signature, split screen collage",
            aspectRatio: run.brief.aspectRatio as AspectRatio,
            candidates: 1,
            outputFormat: "png",
            quality: "standard",
          });
          const visualAssetId = proposal[0];
          if (!visualAssetId) {
            throw new CapabilityError(
              "The image proposal was not created.",
              true,
              "image_proposal_failed",
            );
          }
          const outcome = await generateCandidates(db, {
            visualAssetIds: [visualAssetId],
            provider: candidate.provider,
            model: candidate.id,
            connectionId: candidate.connectionId,
          });
          if (outcome.status !== "succeeded" || outcome.generated.length === 0) {
            throw new CapabilityError(
              outcome.error?.message ?? "Image generation failed for an unknown reason.",
              true,
              "image_generation_failed",
            );
          }
          const generatedId = outcome.generated[0]!;
          await reviewCandidate(
            db,
            generatedId,
            "approve",
            "Auto-approved by the production orchestrator; awaiting human review.",
          );
          const { data: candidateAsset } = await db
            .from("visual_assets")
            .select("asset_id")
            .eq("id", generatedId)
            .maybeSingle();
          if (!candidateAsset?.asset_id) {
            throw new CapabilityError(
              "The generated image has no library asset yet.",
              true,
              "image_asset_missing",
            );
          }
          // Output validation: the provider's image must have produced a real,
          // ready library asset with image bytes and positive dimensions before
          // it can satisfy the scene (or be accepted as a fallback success).
          const { data: validatedAsset } = await db
            .from("assets")
            .select("name, width, height, mime_type, byte_size, status")
            .eq("id", candidateAsset.asset_id)
            .maybeSingle();
          if (
            !validatedAsset ||
            !validatedAsset.mime_type?.startsWith("image/") ||
            (validatedAsset.width ?? 0) <= 0 ||
            (validatedAsset.height ?? 0) <= 0 ||
            (validatedAsset.byte_size ?? 0) <= 0 ||
            validatedAsset.status === "archived"
          ) {
            throw new CapabilityError(
              `Generated image failed output validation (asset ${candidateAsset.asset_id} is missing, empty, or not a valid image).`,
              true,
              "image_output_invalid",
            );
          }
          selected = {
            model: candidate,
            generatedId,
            libraryAssetId: candidateAsset.asset_id,
            libraryAsset: {
              name: validatedAsset.name ?? null,
              width: validatedAsset.width ?? null,
              height: validatedAsset.height ?? null,
              mimeType: validatedAsset.mime_type ?? null,
              byteSize: validatedAsset.byte_size ?? null,
            },
            index,
          };
          break;
        } catch (error) {
          lastError = error;
          const next = candidates[index + 1];
          if (!next) break;
          const reason = (error instanceof Error ? error.message : "unknown error").slice(0, 300);
          const record = {
            at: new Date().toISOString(),
            role: "image",
            from: `${candidate.provider}/${candidate.id}`,
            to: `${next.provider}/${next.id}`,
            reason,
          };
          fallbackRecords.push(record);
          await context.log(
            `Image provider ${record.from} failed; falling back to ${record.to}: ${reason}`,
            { fallback: record },
            "warn",
          );
        }
      }
      if (!selected) {
        throw lastError instanceof CapabilityError
          ? lastError
          : new CapabilityError(
              lastError instanceof Error
                ? lastError.message
                : "Image generation failed for an unknown reason.",
              true,
              "image_generation_failed",
            );
      }

      const model = selected.model;
      const record = await getComposition(db, compositionId);
      if (!record?.composition) {
        throw new CapabilityError(
          "The composition has validation errors.",
          false,
          "invalid_composition",
        );
      }
      await insertImageIntoScene(db, {
        compositionId,
        sceneId: nextScene.id,
        libraryAssetId: selected.libraryAssetId,
        expectedRevision: record.revision,
      });
      const libraryAsset = selected.libraryAsset;
      const productionAssetId = await ensureProductionAsset(db, {
        workspaceId: run.workspaceId,
        projectId: run.projectId,
        runId: run.id,
        kind: "image",
        name: `${nextScene.title} — scene image`,
        libraryAssetId: selected.libraryAssetId,
        width: libraryAsset.width,
        height: libraryAsset.height,
        provenance: {
          source: "generated",
          provider: model.provider,
          model: model.id,
          prompt,
          visualAssetId: selected.generatedId,
          sceneId: nextScene.id,
          runId: run.id,
        },
      });
      const entry = {
        sceneId: nextScene.id,
        title: nextScene.title,
        assetId: selected.libraryAssetId,
        visualAssetId: selected.generatedId,
        productionAssetId,
        prompt,
        provider: model.provider,
        model: model.id,
        width: libraryAsset.width,
        height: libraryAsset.height,
        mimeType: libraryAsset.mimeType,
        byteSize: libraryAsset.byteSize,
        validated: true,
      };
      const nextImages = [...images, entry];
      const usage: UsageRecord[] = await buildImageUsage(db, model);
      const output = {
        ...previous,
        images: nextImages,
        model,
        totalScenes: storyboard.scenes.length,
        fallbackUsed: previous.fallbackUsed === true || selected.index > 0,
        fallbacks: fallbackRecords,
      };
      if (nextImages.length < storyboard.scenes.length) {
        return {
          status: "pending",
          output,
          provider: model.provider,
          model: model.id,
          usage,
          message: `Generated image ${nextImages.length}/${storyboard.scenes.length} (${nextScene.title}).`,
        };
      }
      return {
        status: "succeeded",
        output,
        provider: model.provider,
        model: model.id,
        usage,
      };
    },
  });
}

function buildImagePrompt(
  run: ProductionRunRecord,
  scene: StoryboardScene,
  profile: ChannelProfileContent | null,
): string {
  const shot = scene.shots[0];
  const tone = run.brief.tone ?? profile?.tone ?? "clear and engaging";
  const parts = [
    `Cinematic editorial still illustration for a ${tone} educational video about ${run.brief.topic}.`,
    `Scene: ${scene.title}. ${scene.purpose}`.trim(),
    shot?.visualDirection ? `Visual: ${shot.visualDirection}` : "",
    shot?.cameraInstruction ? `Camera: ${shot.cameraInstruction}` : "",
    profile?.visualStyle.palette.length
      ? `Brand palette: ${profile.visualStyle.palette.join(", ")}.`
      : "",
    profile?.visualStyle.notes ? `Style notes: ${profile.visualStyle.notes}` : "",
    "One clear focal subject, rich lighting, clean composition, high detail. No text, no captions, no watermarks, no logos.",
  ].filter(Boolean);
  return parts.join(" ").slice(0, 1000);
}

async function buildImageUsage(
  db: DB,
  model: { provider: string; id: string },
): Promise<UsageRecord[]> {
  return [
    {
      provider: model.provider,
      model: model.id,
      operation: "image.generate",
      unit: "images",
      input: 0,
      output: 1,
      costUsd: null, // per-image pricing is not modelled; the API Hub records it unpriced too.
    },
  ];
}

interface VoiceChoice {
  connectionId: string;
  provider: string;
  modelId: string | null;
  voiceId: string;
  voiceName: string;
}

async function chooseVoice(
  db: DB,
  run: ProductionRunRecord,
  workspaceId: string,
  preferences?: { connectionId?: string | null; provider?: string | null; modelId?: string | null },
): Promise<VoiceChoice> {
  const profile = await loadProfileContent(db, run);
  const allowTest = testProvidersAllowed(run);
  const connections = await listVoiceConnections(db, workspaceId);
  const usable = connections.filter(
    (connection) =>
      (connection.status === "healthy" || connection.status === "untested") &&
      (allowTest ||
        productionGradeReference({
          provider: connection.connectionProvider ?? "",
          connectionId: connection.id,
          model: connection.defaultModelId,
        })),
  );
  const preferred =
    (preferences?.connectionId
      ? usable.find((connection) => connection.id === preferences.connectionId)
      : undefined) ??
    (profile?.narration.connectionId
      ? usable.find((connection) => connection.id === profile.narration.connectionId)
      : undefined);
  const real = usable.filter((connection) => connection.id !== "mock");
  const connection =
    preferred ??
    (preferences?.provider
      ? real.find((candidate) => candidate.connectionProvider === preferences.provider)
      : undefined) ??
    real.find((candidate) => candidate.connectionProvider === "elevenlabs") ??
    real[0] ??
    usable[0];
  if (!connection) {
    throw new CapabilityError(
      "No voice connection is available in the API Hub.",
      false,
      "no_voice",
    );
  }
  const profileConnectionMatches =
    !preferences?.connectionId || preferences.connectionId === profile?.narration.connectionId;
  let voiceId = profileConnectionMatches ? (profile?.narration.voiceId ?? null) : null;
  let voiceName = profileConnectionMatches ? (profile?.narration.voiceName ?? null) : null;
  if (!voiceId) {
    let voices;
    try {
      voices = await listVoices(db, connection.id, {}, { modelId: connection.defaultModelId });
    } catch (error) {
      throw new CapabilityError(
        error instanceof Error
          ? error.message
          : "Could not list voices for the connected provider.",
        true,
        "voice_list_failed",
      );
    }
    const picked =
      (voiceName
        ? voices.find((voice) => voice.name.toLowerCase() === voiceName!.toLowerCase())
        : undefined) ?? voices[0];
    if (!picked) {
      throw new CapabilityError(
        "The connected voice provider returned no voices.",
        false,
        "no_voice",
      );
    }
    voiceId = picked.id;
    voiceName = picked.name;
  }
  return {
    connectionId: connection.id,
    provider: connection.connectionProvider ?? "mock",
    modelId:
      preferences?.modelId ?? connection.defaultModelId ?? profile?.narration.modelId ?? null,
    voiceId,
    voiceName: voiceName ?? "Narrator",
  };
}

async function narrationAvailability(
  db: DB,
  workspaceId: string,
  allowTest = false,
): Promise<CapabilityAvailability> {
  const connections = await listVoiceConnections(db, workspaceId);
  const usable = connections.filter(
    (connection) =>
      (connection.status === "healthy" || connection.status === "untested") &&
      (allowTest ||
        productionGradeReference({
          provider: connection.connectionProvider ?? "",
          connectionId: connection.id,
          model: connection.defaultModelId,
        })),
  );
  if (usable.length === 0) {
    return {
      available: false,
      reason:
        "No healthy production-grade voice connection is available in the API Hub (mock/test voices are excluded from production).",
      providers: [],
    };
  }
  return {
    available: true,
    providers: [
      ...new Set(
        usable.map(
          (connection) => connection.connectionProvider ?? connection.providerName ?? "voice",
        ),
      ),
    ],
  };
}

/**
 * Worst-case voice candidates for the next narration line (stored/current
 * voice, primary binding and blueprint-compatible fallbacks). Used only for
 * budget estimation; test providers are excluded unless explicitly allowed.
 */
async function voiceBudgetCandidates(
  db: DB,
  run: ProductionRunRecord,
  workspaceId: string,
  input: Record<string, unknown>,
  previousOutput: Record<string, unknown> | null,
): Promise<Array<{ provider: string; modelId: string | null }>> {
  const allowTest = testProvidersAllowed(run);
  const storedVoice = asRecord(previousOutput?.voice);
  const candidates: Array<{ provider: string; modelId: string | null }> = [];
  const add = (provider: string | null | undefined, modelId: string | null | undefined): void => {
    if (!provider) return;
    if (
      !allowTest &&
      !productionGradeReference({ provider, model: modelId ?? null, connectionId: null })
    ) {
      return;
    }
    if (
      candidates.some((item) => item.provider === provider && item.modelId === (modelId ?? null))
    ) {
      return;
    }
    candidates.push({ provider, modelId: modelId ?? null });
  };
  add(textOf(storedVoice.provider), textOf(storedVoice.modelId));
  add(textOf(input.provider), textOf(input.modelId));
  const blueprintFallbacks = fallbackOptionsFor(run, "voice");
  if (blueprintFallbacks) {
    for (const option of blueprintFallbacks) {
      if (!option.productionGrade && !allowTest) continue;
      if (
        !allowTest &&
        !productionGradeReference({
          provider: option.provider,
          model: option.model,
          entryId: option.entryId,
          connectionId: option.connectionId,
        })
      ) {
        continue;
      }
      add(option.provider, option.model);
    }
  }
  if (candidates.length === 0) {
    try {
      const connections = await listVoiceConnections(db, workspaceId);
      const connection = connections.find(
        (item) =>
          (item.status === "healthy" || item.status === "untested") &&
          (allowTest ||
            productionGradeReference({
              provider: item.connectionProvider ?? "",
              connectionId: item.id,
              model: item.defaultModelId,
            })),
      );
      if (connection) {
        add(
          connection.connectionProvider ?? (connection.id === "mock" ? "mock" : "voice"),
          connection.defaultModelId,
        );
      }
    } catch {
      // Leave empty; the estimate will be unknown and cost caps block safely.
    }
  }
  return candidates;
}

function narrationCapability(db: DB): Capability {
  return capability({
    id: "audio.narration",
    name: "Voice narration",
    description:
      "Generates voiceover one scene at a time through the existing Voice Engine and places takes (with subtitles) on the composition timeline. Uses the blueprint's compatible voice/model fallbacks when a provider fails.",
    kind: "audio",
    providers: ["elevenlabs", "openai", "sarvam"],
    budget: {
      estimate: async (context) => {
        const storyboard = context.run.storyboard;
        const previous = asRecord(context.previousOutput);
        const segments = Array.isArray(previous.segments) ? previous.segments.length : 0;
        const lines = storyboard
          ? storyboard.scenes
              .map((scene) =>
                scene.shots
                  .map((shot) => shot.narration.trim())
                  .filter(Boolean)
                  .join(" "),
              )
              .filter(Boolean)
          : [];
        const next = lines[segments];
        if (!next) return { costUsd: 0, characters: 0 };
        // Reserve the worst-case compatible fallback chain for this line. Any
        // unpriced candidate keeps the estimate unknown, so a cost cap blocks
        // before a provider call unless allowUnknownCosts is enabled.
        try {
          const candidates = await voiceBudgetCandidates(
            db,
            context.run,
            context.workspaceId,
            context.input,
            context.previousOutput,
          );
          let worstCost = 0;
          let unknown = false;
          for (const candidate of candidates) {
            const cost = await estimateUsageCost(db, {
              provider: candidate.provider,
              model: candidate.modelId,
              unit: "characters",
              input: next.length,
              output: 0,
            });
            if (cost == null) {
              unknown = true;
              break;
            }
            worstCost += cost;
          }
          return { costUsd: unknown ? null : worstCost, characters: next.length };
        } catch {
          return { costUsd: null, characters: next.length };
        }
      },
    },
    availability: (workspaceId, availabilityContext) =>
      narrationAvailability(
        db,
        workspaceId,
        availabilityContext?.run ? testProvidersAllowed(availabilityContext.run) : false,
      ),
    execute: async (context) => {
      const run = context.run;
      const storyboard = requireStoryboard(run);
      const compositionId = requireComposition(context);
      const previous = asRecord(context.previousOutput);
      const segments = Array.isArray(previous.segments)
        ? (previous.segments as Array<Record<string, unknown>>)
        : [];
      const storedVoice = asRecord(previous.voice);
      const narrationRole = textOf(context.input.role) === "dialogue" ? "dialogue" : "voiceover";
      type VoicePreferences = {
        connectionId?: string | null;
        provider?: string | null;
        modelId?: string | null;
      };
      const voicePreferences: VoicePreferences = {
        connectionId: textOf(context.input.connectionId),
        provider: textOf(context.input.provider),
        modelId: textOf(context.input.modelId),
      };
      const storedChoiceRaw: VoiceChoice | null =
        textOf(storedVoice.connectionId) && textOf(storedVoice.voiceId)
          ? {
              connectionId: String(storedVoice.connectionId),
              provider: textOf(storedVoice.provider) ?? "voice",
              modelId: textOf(storedVoice.modelId),
              voiceId: String(storedVoice.voiceId),
              voiceName: textOf(storedVoice.voiceName) ?? "Narrator",
            }
          : null;
      const storedChoice =
        storedChoiceRaw &&
        (testProvidersAllowed(run) ||
          productionGradeReference({
            provider: storedChoiceRaw.provider,
            model: storedChoiceRaw.modelId,
            connectionId: storedChoiceRaw.connectionId,
          }))
          ? storedChoiceRaw
          : null;

      const lines = storyboard.scenes
        .map((scene) => ({
          scene,
          script: scene.shots
            .map((shot) => shot.narration.trim())
            .filter(Boolean)
            .join(" "),
        }))
        .filter((entry) => entry.script.length > 0);
      const next = lines[segments.length];
      if (!next) {
        let voice: VoiceChoice | null = storedChoice;
        if (!voice) {
          try {
            voice = await chooseVoice(db, run, context.workspaceId, voicePreferences);
          } catch {
            voice = null;
          }
        }
        return {
          status: "succeeded",
          output: {
            ...previous,
            segments,
            ...(voice ? { voice } : {}),
            totalScenes: lines.length,
          },
          provider: voice?.provider,
          model: voice?.modelId ?? undefined,
        };
      }

      // Compatible fallback options. Blueprint runs only try the alternatives
      // identified by the blueprint; legacy runs keep their single binding.
      const preferences: VoicePreferences[] = [];
      const addPreference = (preference: VoicePreferences): void => {
        const key = (item: VoicePreferences) =>
          `${item.connectionId ?? ""}|${item.provider ?? ""}|${item.modelId ?? ""}`;
        if (preferences.some((item) => key(item) === key(preference))) return;
        preferences.push(preference);
      };
      if (storedChoice) {
        addPreference({
          connectionId: storedChoice.connectionId,
          provider: storedChoice.provider,
          modelId: storedChoice.modelId,
        });
      }
      addPreference(voicePreferences);
      const blueprintFallbacks = fallbackOptionsFor(run, "voice");
      if (blueprintFallbacks) {
        for (const option of blueprintFallbacks) {
          if (!option.productionGrade && !testProvidersAllowed(run)) continue;
          if (
            !testProvidersAllowed(run) &&
            !productionGradeReference({
              provider: option.provider,
              model: option.model,
              entryId: option.entryId,
              connectionId: option.connectionId,
            })
          ) {
            continue;
          }
          addPreference({
            connectionId: option.connectionId,
            provider: option.provider,
            modelId: option.model,
          });
        }
      }

      const profile = await loadProfileContent(db, run);
      const rawLanguage = run.brief.language ?? profile?.language ?? "en";
      const language = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(rawLanguage)
        ? rawLanguage
        : undefined;
      const storedFallbacks = Array.isArray(previous.fallbacks)
        ? (previous.fallbacks as Array<Record<string, unknown>>)
        : [];
      const fallbackRecords = [...storedFallbacks];
      let chosen: {
        choice: VoiceChoice;
        segmentId: string;
        outcome: { generationId?: string; durationMs?: number };
        index: number;
      } | null = null;
      let lastError: unknown = null;

      const sameAsStored = (preference: VoicePreferences): boolean =>
        Boolean(storedChoice) &&
        (preference.connectionId ?? "") === (storedChoice?.connectionId ?? "") &&
        (preference.provider ?? "") === (storedChoice?.provider ?? "") &&
        (preference.modelId ?? "") === (storedChoice?.modelId ?? "");

      for (let index = 0; index < preferences.length; index += 1) {
        const preference = preferences[index]!;
        let choice: VoiceChoice;
        try {
          choice =
            sameAsStored(preference) && storedChoice
              ? storedChoice
              : await chooseVoice(db, run, context.workspaceId, preference);
        } catch (error) {
          lastError = error;
          const nextPreference = preferences[index + 1];
          if (nextPreference) {
            const reason = (error instanceof Error ? error.message : "unknown error").slice(0, 300);
            const record = {
              at: new Date().toISOString(),
              role: "voice",
              from: `${preference.provider ?? "connection"}/${preference.modelId ?? preference.connectionId ?? ""}`,
              to: `${nextPreference.provider ?? "connection"}/${nextPreference.modelId ?? nextPreference.connectionId ?? ""}`,
              reason,
            };
            fallbackRecords.push(record);
            await context.log(
              `Voice provider ${record.from} could not be selected; falling back to ${record.to}: ${reason}`,
              { fallback: record },
              "warn",
            );
          }
          continue;
        }
        try {
          const segmentId = await createSegment(db, context.workspaceId, {
            projectId: run.projectId,
            compositionId,
            sceneId: next.scene.id,
            role: narrationRole,
            connectionId: choice.connectionId,
            voiceId: choice.voiceId,
            voiceName: choice.voiceName,
            modelId: choice.modelId ?? undefined,
            ...(language ? { language } : {}),
            script: next.script,
          });
          const outcome = await generateSegment(db, segmentId);
          if (outcome.status !== "succeeded") {
            throw new CapabilityError(
              outcome.error || "Narration generation failed.",
              true,
              "narration_failed",
            );
          }
          chosen = { choice, segmentId, outcome, index };
          break;
        } catch (error) {
          lastError = error;
          const nextPreference = preferences[index + 1];
          if (!nextPreference) break;
          const reason = (error instanceof Error ? error.message : "unknown error").slice(0, 300);
          const record = {
            at: new Date().toISOString(),
            role: "voice",
            from: `${choice.provider}/${choice.modelId ?? ""}`,
            to: `${nextPreference.provider ?? "connection"}/${nextPreference.modelId ?? nextPreference.connectionId ?? ""}`,
            reason,
          };
          fallbackRecords.push(record);
          await context.log(
            `Voice provider ${record.from} failed; falling back to ${record.to}: ${reason}`,
            { fallback: record },
            "warn",
          );
        }
      }
      if (!chosen) {
        throw lastError instanceof CapabilityError
          ? lastError
          : new CapabilityError(
              lastError instanceof Error
                ? lastError.message
                : "Narration generation failed for an unknown reason.",
              true,
              "narration_failed",
            );
      }

      const choice = chosen.choice;
      await placeSegmentOnTimeline(db, {
        compositionId,
        segmentId: chosen.segmentId,
        fitScene: true,
        subtitles: true,
      });
      const costUsd = await estimateUsageCost(db, {
        provider: choice.provider,
        model: choice.modelId,
        unit: "characters",
        input: next.script.length,
        output: 0,
      });
      const usage: UsageRecord[] = [
        {
          provider: choice.provider,
          model: choice.modelId ?? null,
          operation: "audio.narration",
          unit: "characters",
          input: next.script.length,
          output: 0,
          costUsd,
        },
      ];
      const nextSegments = [
        ...segments,
        {
          sceneId: next.scene.id,
          segmentId: chosen.segmentId,
          generationId: chosen.outcome.generationId,
          durationMs: chosen.outcome.durationMs,
          script: next.script,
          provider: choice.provider,
          model: choice.modelId ?? undefined,
        },
      ];
      const output = {
        ...previous,
        segments: nextSegments,
        voice: choice,
        totalScenes: lines.length,
        fallbackUsed: previous.fallbackUsed === true || chosen.index > 0,
        fallbacks: fallbackRecords,
      };
      if (nextSegments.length < lines.length) {
        return {
          status: "pending",
          output,
          provider: choice.provider,
          model: choice.modelId ?? undefined,
          usage,
          message: `Narrated scene ${nextSegments.length}/${lines.length}.`,
        };
      }
      return {
        status: "succeeded",
        output,
        provider: choice.provider,
        model: choice.modelId ?? undefined,
        usage,
      };
    },
  });
}

function renderCapability(db: DB): Capability {
  return capability({
    id: "video.render",
    name: "Native video render",
    description:
      "Checks duration compliance (with one bounded correction), then renders the composition to MP4 through the existing render queue and worker (resvg → ffmpeg). Long-running and asynchronous.",
    kind: "render",
    providers: ["local-render-worker"],
    budget: {
      estimate: async (context) => {
        // Once a render job exists, polling/requeueing is free. Before the first
        // request, reserve worst-case narration-speed correction cost when the
        // composition is outside the target duration tolerance.
        const previous = asRecord(context.previousOutput);
        if (textOf(previous.jobId)) return { costUsd: 0 };
        const compositionId =
          textOf(context.input.compositionId) ??
          textOf(context.stageOutputs.editing?.compositionId);
        if (!compositionId) return { costUsd: 0 };
        try {
          const record = await getComposition(db, compositionId);
          if (!record?.composition) return { costUsd: 0 };
          const actual = getCompositionDuration(record.composition) / (record.composition.fps || 1);
          const policy = resolveDurationPolicy(context.run.brief);
          const comparison = evaluateDuration(actual, policy);
          if (comparison.withinTolerance || comparison.actualSeconds < comparison.targetSeconds) {
            return { costUsd: 0 };
          }
          const narration = asRecord(context.stageOutputs.narration);
          const segments = Array.isArray(narration.segments) ? narration.segments : [];
          if (segments.length === 0) return { costUsd: 0 };
          const characters = segments.reduce(
            (sum, segment) => sum + (textOf(asRecord(segment).script)?.length ?? 0),
            0,
          );
          const voice = asRecord(narration.voice);
          const provider = textOf(voice.provider);
          const modelId = textOf(voice.modelId);
          if (!provider) return { costUsd: null, characters };
          if (
            !testProvidersAllowed(context.run) &&
            !productionGradeReference({
              provider,
              model: modelId,
              connectionId: textOf(voice.connectionId),
            })
          ) {
            return { costUsd: null, characters };
          }
          if (provider === "mock") return { costUsd: 0, characters };
          let costUsd: number | null = null;
          try {
            costUsd = await estimateUsageCost(db, {
              provider,
              model: modelId,
              unit: "characters",
              input: characters,
              output: 0,
            });
          } catch {
            costUsd = null;
          }
          return { costUsd, characters };
        } catch {
          return { costUsd: null };
        }
      },
    },
    availability: async () => ({
      available: true,
      providers: ["local-render-worker"],
    }),
    execute: async (context) => {
      const compositionId = requireComposition(context);
      const previous = asRecord(context.previousOutput);
      const existingJobId = textOf(previous.jobId);
      if (!existingJobId) {
        // Duration compliance is checked and corrected before the first render
        // request; a still-noncompliant composition fails before any render is
        // queued, so it can never reach delivery.
        const compliance = await enforceDurationCompliance(db, context.run, compositionId);
        const target = compliance.targetSeconds;
        if (Math.abs(compliance.deviationSeconds) > compliance.toleranceSeconds + 1e-9) {
          await context.log(
            `Duration drift: ${compliance.actualSeconds}s vs ${target}s target ±${compliance.toleranceSeconds}s${compliance.correctionAttempted ? ` after ${compliance.correctionMethod} correction` : ""}.`,
            { durationCompliance: compliance },
            "error",
          );
          throw new CapabilityError(
            `Duration compliance failed: the composition is ${compliance.actualSeconds}s, target ${target}s (tolerance ±${compliance.toleranceSeconds}s, deviation ${compliance.deviationSeconds >= 0 ? "+" : ""}${compliance.deviationSeconds}s)${compliance.correctionAttempted ? ` after a ${compliance.correctionMethod} correction attempt` : "; correction was not available"}.${compliance.correctionNotes.length ? ` ${compliance.correctionNotes.join(" ")}` : ""}`,
            false,
            "duration_noncompliant",
          );
        }
        await context.log(
          compliance.correctionAttempted
            ? `Duration drift detected (${compliance.originallyMeasuredSeconds}s vs ${target}s target ±${compliance.toleranceSeconds}s); corrected via ${compliance.correctionMethod} to ${compliance.actualSeconds}s (deviation ${compliance.deviationSeconds}s accepted within tolerance).`
            : `Duration compliant: ${compliance.actualSeconds}s vs ${target}s target ±${compliance.toleranceSeconds}s (deviation ${compliance.deviationSeconds}s accepted).`,
          { durationCompliance: compliance },
          "info",
        );
        const jobId = await requestRender(db, compositionId);
        return {
          status: "pending",
          output: {
            jobId,
            compositionId,
            status: "queued",
            durationCompliance: compliance,
          },
          usage: compliance.usage,
          message: `Render job queued for the render worker after duration check (${compliance.actualSeconds}s vs ${target}s target).`,
        };
      }
      const { data: job } = await db
        .from("render_jobs")
        .select("id, status, progress, error, output_path, output_bytes")
        .eq("id", existingJobId)
        .maybeSingle();
      if (!job) {
        throw new CapabilityError("The render job no longer exists.", true, "render_job_missing");
      }
      const durationCompliance = previous.durationCompliance ?? null;
      if (job.status === "succeeded") {
        if (!job.output_path) {
          throw new CapabilityError(
            "The render finished without an output file.",
            false,
            "render_output_missing",
          );
        }
        return {
          status: "succeeded",
          output: {
            jobId: existingJobId,
            compositionId,
            status: "succeeded",
            outputPath: job.output_path,
            outputBytes: job.output_bytes ?? null,
            durationCompliance,
          },
        };
      }
      if (job.status === "failed" || job.status === "canceled") {
        const requeueCount = typeof previous.requeueCount === "number" ? previous.requeueCount : 0;
        if (requeueCount < 1) {
          const newJobId = await requestRender(db, compositionId);
          return {
            status: "pending",
            output: {
              jobId: newJobId,
              compositionId,
              status: "queued",
              requeueCount: requeueCount + 1,
              durationCompliance,
            },
            message: `Render ${job.status}; queued a fresh render job.`,
          };
        }
        throw new CapabilityError(
          `The render failed: ${job.error ?? "unknown error"}.`,
          false,
          "render_failed",
        );
      }
      return {
        status: "pending",
        output: {
          jobId: existingJobId,
          compositionId,
          status: job.status,
          progress: job.progress,
          durationCompliance,
        },
        message: `Rendering ${Math.round((job.progress ?? 0) * 100)}%.`,
      };
    },
  });
}

interface QaCheck {
  name: string;
  ok: boolean;
  severity: "error" | "warning";
  detail: string;
}

function qualityCheckCapability(db: DB): Capability {
  return capability({
    id: "qa.verify",
    name: "Quality checks",
    description:
      "Deterministic delivery checks: storyboard validity, composition validation, rendered output, image/narration coverage and duration.",
    kind: "analysis",
    availability: async () => local(),
    execute: async (context) => {
      const run = context.run;
      const checks: QaCheck[] = [];
      const storyboard = run.storyboard;
      checks.push({
        name: "storyboard",
        ok: Boolean(storyboard && storyboard.scenes.length > 0),
        severity: "error",
        detail: storyboard
          ? `${storyboard.scenes.length} scene(s), ${storyboard.totalDurationSeconds}s total`
          : "No storyboard available",
      });

      const compositionId = textOf(context.stageOutputs.editing?.compositionId);
      let compositionDurationSeconds: number | null = null;
      if (compositionId) {
        const record = await getComposition(db, compositionId);
        if (record?.composition) {
          const composition = record.composition;
          const totalFrames = composition.scenes.reduce(
            (sum, scene) => sum + scene.durationInFrames,
            0,
          );
          if (composition.fps > 0) compositionDurationSeconds = totalFrames / composition.fps;
        }
        checks.push({
          name: "composition_valid",
          ok: Boolean(record?.composition),
          severity: "error",
          detail: record?.composition
            ? "Composition passes Video Core validation"
            : "Composition has validation errors",
        });
      } else {
        checks.push({
          name: "composition_valid",
          ok: false,
          severity: "error",
          detail: "No composition was assembled",
        });
      }

      const renderJobId = textOf(context.stageOutputs.render?.jobId);
      const outputPath = textOf(context.stageOutputs.render?.outputPath);
      checks.push({
        name: "rendered_output",
        ok: Boolean(renderJobId && outputPath),
        severity: "error",
        detail: outputPath ? `MP4 available at ${outputPath}` : "No rendered MP4 output",
      });

      // Actual output validation: inspect the render job and the ffprobe media
      // probe the render worker recorded from the produced MP4.
      let renderJob: {
        status: string;
        output_path: string | null;
        output_bytes: number | null;
        media_probe: unknown;
      } | null = null;
      if (renderJobId) {
        const { data } = await db
          .from("render_jobs")
          .select("status, output_path, output_bytes, media_probe")
          .eq("id", renderJobId)
          .maybeSingle();
        renderJob = data ?? null;
      }
      const probeValue = renderJob?.media_probe;
      const probe =
        probeValue && typeof probeValue === "object"
          ? (probeValue as Record<string, unknown>)
          : null;
      const probeDuration = Number(probe?.durationSeconds ?? 0);
      const probeVideoStreams = Number(probe?.videoStreams ?? 0);
      const probeAudioStreams = Number(probe?.audioStreams ?? 0);
      const probeSubtitleStreams = Number(probe?.subtitleStreams ?? 0);
      checks.push({
        name: "render_job",
        ok: Boolean(
          renderJob &&
          renderJob.status === "succeeded" &&
          outputPath &&
          renderJob.output_path === outputPath,
        ),
        severity: "error",
        detail: renderJob
          ? `Render job status ${renderJob.status}${renderJob.output_path ? `, output ${renderJob.output_path}` : ""}`
          : "Render job record is missing",
      });
      checks.push({
        name: "output_bytes",
        ok: (renderJob?.output_bytes ?? 0) > 0,
        severity: "error",
        detail: renderJob?.output_bytes
          ? `${renderJob.output_bytes} bytes uploaded`
          : "No output bytes recorded for the render",
      });
      checks.push({
        name: "media_probe",
        ok: Boolean(probe && probeVideoStreams >= 1 && probeDuration > 0),
        severity: "error",
        detail: probe
          ? `ffprobe: ${probeVideoStreams} video, ${probeAudioStreams} audio, ${probeSubtitleStreams} subtitle stream(s), ${probeDuration}s`
          : "No media probe recorded — the rendered MP4 was not validated",
      });
      if (probe) {
        checks.push({
          name: "video_stream",
          ok:
            probeVideoStreams >= 1 && Number(probe.width ?? 0) > 0 && Number(probe.height ?? 0) > 0,
          severity: "error",
          detail: `${String(probe.videoCodec ?? "unknown")} ${Number(probe.width ?? 0)}x${Number(probe.height ?? 0)} @ ${Number(probe.fps ?? 0)}fps`,
        });
        const format = run.plan?.format;
        if (format) {
          checks.push({
            name: "resolution",
            ok:
              Number(probe.width ?? 0) === format.width &&
              Number(probe.height ?? 0) === format.height,
            severity: "warning",
            detail: `Probed ${Number(probe.width ?? 0)}x${Number(probe.height ?? 0)} vs planned ${format.width}x${format.height}`,
          });
        }
        // The rendered MP4 must match the actual composition that was rendered.
        // Narration can legitimately retime scene durations after the storyboard
        // was planned, so the composition duration is authoritative here and the
        // storyboard drift is reported separately as a warning.
        const expectedDuration =
          compositionDurationSeconds ?? storyboard?.totalDurationSeconds ?? null;
        if (expectedDuration != null) {
          const drift = Math.abs(probeDuration - expectedDuration);
          const tolerance = Math.max(1.5, expectedDuration * 0.08);
          checks.push({
            name: "rendered_duration",
            ok: drift <= tolerance,
            severity: "error",
            detail: `${probeDuration}s rendered vs ${expectedDuration.toFixed(3)}s ${compositionDurationSeconds != null ? "composition" : "storyboard"} (tolerance ${tolerance.toFixed(1)}s)`,
          });
        }
        if (
          compositionDurationSeconds != null &&
          storyboard &&
          storyboard.totalDurationSeconds > 0
        ) {
          const retimeDrift =
            Math.abs(compositionDurationSeconds - storyboard.totalDurationSeconds) /
            storyboard.totalDurationSeconds;
          checks.push({
            name: "composition_duration_vs_storyboard",
            ok: retimeDrift <= 0.25,
            severity: "warning",
            detail: `${compositionDurationSeconds.toFixed(2)}s composition vs ${storyboard.totalDurationSeconds}s storyboard (${Math.round(retimeDrift * 100)}% difference, e.g. narration/audio retiming)`,
          });
        }
      }

      // Target-duration compliance: the rendered MP4 must be within the
      // configured tolerance of the brief's target. Actual duration and the
      // accepted (or rejected) deviation are recorded in QA output and later
      // in delivery metadata.
      const durationPolicy = resolveDurationPolicy(run.brief);
      const targetEvaluation =
        probeDuration > 0 ? evaluateDuration(probeDuration, durationPolicy) : null;
      checks.push({
        name: "target_duration",
        ok: Boolean(targetEvaluation?.withinTolerance),
        severity: "error",
        detail: targetEvaluation
          ? `${targetEvaluation.actualSeconds}s rendered vs ${targetEvaluation.targetSeconds}s target ±${targetEvaluation.toleranceSeconds}s (deviation ${targetEvaluation.deviationSeconds >= 0 ? "+" : ""}${targetEvaluation.deviationSeconds}s, tolerance source: ${durationPolicy.source})${targetEvaluation.accepted ? " — accepted deviation" : " — outside tolerance"}`
          : "No rendered duration available for target-duration compliance",
      });

      const imagesOutput = asRecord(context.stageOutputs.assets);
      const images = Array.isArray(imagesOutput.images) ? imagesOutput.images : [];
      if (run.brief.includeImages) {
        if (imagesOutput.images === undefined) {
          checks.push({
            name: "images",
            ok: false,
            severity: "warning",
            detail: "Scene images were not generated (the image stage was skipped or unavailable).",
          });
        } else if (storyboard && images.length < storyboard.scenes.length) {
          checks.push({
            name: "images",
            ok: false,
            severity: "error",
            detail: `Only ${images.length}/${storyboard.scenes.length} scene images were placed.`,
          });
        } else {
          checks.push({
            name: "images",
            ok: true,
            severity: "error",
            detail: `${images.length} scene image(s) placed.`,
          });
        }
        // Output validation for every image used in the production: the
        // library asset must exist, be a non-empty image with dimensions and
        // not be archived.
        const assetIds = images
          .map((image) => textOf(asRecord(image).assetId))
          .filter((value): value is string => Boolean(value));
        if (assetIds.length !== images.length || assetIds.length === 0) {
          checks.push({
            name: "image_assets",
            ok: false,
            severity: "error",
            detail: `${assetIds.length}/${images.length} placed image(s) have a library asset id.`,
          });
        } else {
          const { data: assetRows } = await db
            .from("assets")
            .select("id, width, height, mime_type, byte_size, status")
            .in("id", assetIds);
          const byId = new Map((assetRows ?? []).map((row) => [row.id, row]));
          const invalid = assetIds.filter((id) => {
            const asset = byId.get(id);
            return (
              !asset ||
              asset.status === "archived" ||
              !asset.mime_type?.startsWith("image/") ||
              (asset.width ?? 0) <= 0 ||
              (asset.height ?? 0) <= 0 ||
              (asset.byte_size ?? 0) <= 0
            );
          });
          checks.push({
            name: "image_assets",
            ok: invalid.length === 0,
            severity: "error",
            detail:
              invalid.length === 0
                ? `${assetIds.length} image asset(s) validated (image format, dimensions, bytes)`
                : `${invalid.length} image asset(s) failed validation: ${invalid.join(", ")}`,
          });
        }
      }

      const narrationOutput = asRecord(context.stageOutputs.narration);
      const segments = Array.isArray(narrationOutput.segments) ? narrationOutput.segments : [];
      if (segments.length > 0) {
        checks.push({
          name: "audio_stream",
          ok: probeAudioStreams >= 1,
          severity: "error",
          detail: probe
            ? `${probeAudioStreams} audio stream(s)${probe.audioCodec ? ` (${String(probe.audioCodec)})` : ""}`
            : "Media probe was not available",
        });
        checks.push({
          name: "subtitle_stream",
          ok: probeSubtitleStreams >= 1,
          severity: "error",
          detail: probe
            ? `${probeSubtitleStreams} subtitle stream(s) in the MP4`
            : "Media probe was not available",
        });
      }
      if (run.brief.includeNarration) {
        const narratedScenes = storyboard
          ? storyboard.scenes.filter((scene) =>
              scene.shots.some((shot) => shot.narration.trim().length > 0),
            ).length
          : 0;
        if (narrationOutput.segments === undefined) {
          checks.push({
            name: "narration",
            ok: false,
            severity: "warning",
            detail: "Narration was not generated (the narration stage was skipped or unavailable).",
          });
        } else {
          checks.push({
            name: "narration",
            ok: segments.length >= narratedScenes,
            severity: "error",
            detail: `${segments.length}/${narratedScenes} narrated scene(s) placed.`,
          });
        }
      }

      if (storyboard) {
        const target = run.brief.durationSeconds;
        const actual = storyboard.totalDurationSeconds;
        const drift = Math.abs(actual - target) / target;
        checks.push({
          name: "duration",
          ok: drift <= 0.25,
          severity: "warning",
          detail: `${actual}s storyboard vs ${target}s target (${Math.round(drift * 100)}% difference)`,
        });
      }

      const failed = checks.filter((check) => !check.ok && check.severity === "error");
      if (failed.length > 0) {
        throw new CapabilityError(
          `Quality checks failed: ${failed.map((check) => `${check.name} — ${check.detail}`).join("; ")}`,
          false,
          "qa_failed",
        );
      }
      const warnings = checks
        .filter((check) => !check.ok && check.severity === "warning")
        .map((check) => `${check.name} — ${check.detail}`);
      if (warnings.length > 0) {
        await context.log(
          `Quality checks passed with warnings: ${warnings.join("; ")}`,
          {},
          "warn",
        );
      }
      return {
        status: "succeeded",
        output: {
          passed: true,
          checks,
          warnings,
          duration: targetEvaluation
            ? {
                ...targetEvaluation,
                toleranceSource: durationPolicy.source,
                acceptedDeviationSeconds: targetEvaluation.accepted
                  ? targetEvaluation.deviationSeconds
                  : null,
              }
            : null,
        },
      };
    },
  });
}

function deliveryCapability(db: DB): Capability {
  return capability({
    id: "delivery.package",
    name: "Delivery package",
    description:
      "Registers the final video in the asset registry and assembles the review package (MP4, storyboard, script, images, narration). Leaves the production in AWAITING REVIEW — never publishes.",
    kind: "text",
    availability: async () => local(),
    execute: async (context) => {
      const run = context.run;
      const renderJobId = textOf(context.stageOutputs.render?.jobId);
      const outputPath = textOf(context.stageOutputs.render?.outputPath);
      if (!renderJobId || !outputPath) {
        throw new CapabilityError(
          "No rendered video is available to deliver.",
          false,
          "missing_render",
        );
      }
      const compositionId = textOf(context.stageOutputs.editing?.compositionId);
      const storyboard = run.storyboard;
      const script = textOf(context.stageOutputs.script?.script) ?? "";
      const images = Array.isArray(asRecord(context.stageOutputs.assets).images)
        ? (asRecord(context.stageOutputs.assets).images as Array<Record<string, unknown>>)
        : [];
      const narration = Array.isArray(asRecord(context.stageOutputs.narration).segments)
        ? (asRecord(context.stageOutputs.narration).segments as Array<Record<string, unknown>>)
        : [];
      const outputBytes =
        typeof context.stageOutputs.render?.outputBytes === "number"
          ? (context.stageOutputs.render?.outputBytes as number)
          : null;
      // Record the actual rendered duration and any accepted deviation rather
      // than the planned/storyboard duration.
      const qaDuration = asRecord(asRecord(context.stageOutputs.quality_check).duration);
      const renderCompliance = asRecord(context.stageOutputs.render?.durationCompliance);
      const actualDurationSeconds =
        typeof qaDuration.actualSeconds === "number"
          ? qaDuration.actualSeconds
          : typeof renderCompliance.actualSeconds === "number"
            ? renderCompliance.actualSeconds
            : (storyboard?.totalDurationSeconds ?? run.brief.durationSeconds);
      const targetDurationSeconds =
        typeof qaDuration.targetSeconds === "number"
          ? qaDuration.targetSeconds
          : run.brief.durationSeconds;
      const durationToleranceSeconds =
        typeof qaDuration.toleranceSeconds === "number"
          ? qaDuration.toleranceSeconds
          : typeof renderCompliance.toleranceSeconds === "number"
            ? renderCompliance.toleranceSeconds
            : null;
      const acceptedDeviationSeconds =
        typeof qaDuration.acceptedDeviationSeconds === "number"
          ? qaDuration.acceptedDeviationSeconds
          : null;

      const videoAssetId = await ensureProductionAsset(db, {
        workspaceId: run.workspaceId,
        projectId: run.projectId,
        runId: run.id,
        kind: "video",
        name: `${run.title} — final render`,
        storageBucket: "renders",
        storagePath: outputPath,
        mimeType: "video/mp4",
        bytes: outputBytes,
        durationSeconds: actualDurationSeconds,
        provenance: {
          source: "render",
          renderJobId,
          compositionId,
          runId: run.id,
          model: context.stageOutputs.render?.model ?? null,
        },
      });

      const deliverables: Deliverable[] = [
        {
          kind: "video",
          title: `${run.title} — final video`,
          assetId: videoAssetId,
          bucket: "renders",
          path: outputPath,
          renderJobId,
          metadata: {
            compositionId,
            durationSeconds: actualDurationSeconds,
            actualDurationSeconds,
            targetDurationSeconds,
            durationToleranceSeconds,
            acceptedDeviationSeconds,
            durationCompliance: renderCompliance || null,
            width: run.plan?.format.width ?? null,
            height: run.plan?.format.height ?? null,
            fps: run.plan?.format.fps ?? null,
            status: "awaiting_review",
          },
        },
        {
          kind: "storyboard",
          title: "Storyboard and shot list",
          metadata: { storyboard },
        },
        {
          kind: "script",
          title: "Narration script and timing",
          metadata: {
            script,
            wordCount:
              typeof context.stageOutputs.script?.wordCount === "number"
                ? context.stageOutputs.script.wordCount
                : null,
          },
        },
        ...images.map((image) => ({
          kind: "image" as const,
          title: String(image.title ?? "Scene image"),
          metadata: {
            productionAssetId: image.productionAssetId ?? null,
            libraryAssetId: image.assetId ?? null,
            sceneId: image.sceneId ?? null,
            prompt: image.prompt ?? null,
          },
        })),
        ...(narration.length > 0
          ? [
              {
                kind: "audio" as const,
                title: "Narration takes",
                metadata: { segments: narration },
              },
            ]
          : []),
      ];

      return {
        status: "succeeded",
        output: {
          deliverables,
          status: "awaiting_review",
          videoAssetId,
          published: false,
        },
      };
    },
  });
}

function assetDiscoverCapability(db: DB): Capability {
  return capability({
    id: "asset.discover",
    name: "Asset discovery",
    description:
      "Finds ready assets in the workspace library (images, recurring brand assets) that a production can reuse.",
    kind: "discovery",
    availability: async () => local(),
    execute: async (context) => {
      const query = textOf(context.input.query)?.toLowerCase() ?? null;
      const { data, error } = await db
        .from("assets")
        .select("id, name, width, height, mime_type, created_at")
        .eq("workspace_id", context.workspaceId)
        .eq("status", "ready")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw new CapabilityError(error.message, true, "asset_query_failed");
      const assets = (data ?? [])
        .filter((asset) => !query || asset.name.toLowerCase().includes(query))
        .slice(0, 20);
      return {
        status: "succeeded",
        output: {
          assets: assets.map((asset) => ({
            assetId: asset.id,
            name: asset.name,
            width: asset.width,
            height: asset.height,
            mimeType: asset.mime_type,
            createdAt: asset.created_at,
          })),
        },
      };
    },
  });
}

// ─── Registry ──────────────────────────────────────────────────────────────

/**
 * Registers every capability the runtime knows about. Availability of the
 * workspace-specific ones is resolved lazily against the caller's workspace.
 */
export function buildProductionRegistry(db: DB): CapabilityRegistry {
  const registry = new CapabilityRegistry();
  registry.register(briefCompileCapability(db));
  registry.register(scriptCompileCapability());
  registry.register(storyboardCompileCapability());
  registry.register(compositionAssembleCapability(db));
  registry.register(textGenerateCapability(db));
  registry.register(imageGenerateCapability(db));
  registry.register(narrationCapability(db));
  registry.register(renderCapability(db));
  registry.register(qualityCheckCapability(db));
  registry.register(deliveryCapability(db));
  registry.register(assetDiscoverCapability(db));

  registry.register(
    unavailableCapability({
      id: "research.web",
      name: "Web research",
      description: "Researches a topic on the web before scripting, with sources.",
      kind: "discovery",
      reason: "No web research/search provider is connected in this workspace.",
    }),
  );
  registry.register(
    unavailableCapability({
      id: "video.generate",
      name: "AI video generation",
      description: "Generates motion footage or AI video clips for scenes.",
      kind: "video",
      reason:
        "No AI video-generation provider is connected. Scene motion is produced by the composition renderer instead.",
    }),
  );
  registry.register(
    unavailableCapability({
      id: "animation.generate",
      name: "Animation generation",
      description: "Generates bespoke character or motion animation.",
      kind: "animation",
      reason:
        "No animation-generation engine is registered; motion comes from Video Core presets/keyframes.",
    }),
  );
  registry.register(
    unavailableCapability({
      id: "character.animate",
      name: "Character animation",
      description: "Rigs and animates characters across shots.",
      kind: "animation",
      reason: "No character animation or rigging engine is connected.",
    }),
  );
  registry.register(
    unavailableCapability({
      id: "render.browser",
      name: "Browser / 3D scene rendering",
      description: "Renders HTML/canvas/3D scenes with the browser renderer.",
      kind: "render",
      reason: "The browser renderer worker is not deployed or running in this environment.",
    }),
  );
  registry.register(
    unavailableCapability({
      id: "visual.analyze",
      name: "Visual intelligence",
      description: "Analyses frames or footage for visual understanding.",
      kind: "analysis",
      reason:
        "Video Analyzer exists as a separate tool; inline visual analysis is not wired into the production runtime yet.",
    }),
  );
  registry.register(
    unavailableCapability({
      id: "audio.music",
      name: "Music generation",
      description: "Generates background music for the production.",
      kind: "audio",
      reason: "No music-generation provider is connected; only narration is available today.",
    }),
  );
  return registry;
}
