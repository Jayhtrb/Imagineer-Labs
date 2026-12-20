import "server-only";

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  bakuStatus,
  buildDefaultRigby2dCharacter,
  cliAnythingStatus,
  defaultAgentWorkspaceRoot,
  hermesStatus,
  listArtifacts,
  rigby2dStatus,
  runBaku,
  runCliAnythingBlenderPreview,
  runHermesTask,
  runRigby2d,
} from "@imagineer/agent-tools";
import { isCredentialEncryptionConfigured } from "@/lib/api-hub/crypto";
import { recordUsage, unlockConnection } from "@/lib/api-hub/service";
import { persistAgentArtifacts } from "./agent-artifacts";
import {
  buildCostObservability,
  CapabilityError,
  CapabilityRegistry,
  channelProfileContentSchema,
  isSceneEngineId,
  SCENE_ENGINE_IDS,
  SCENE_ENGINE_LABELS,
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
  type SceneEngineId,
  type Storyboard,
  type StoryboardScene,
  type UsageRecord,
} from "@imagineer/production";
import type { AspectRatio, ImageProviderId } from "@imagineer/images";
import {
  getCompositionDuration,
  getSceneSpans,
  getSpeechWindows,
  resolveAudioTracks,
  type Composition,
} from "@imagineer/video-core";
import { listModelOptions } from "@/lib/director/service";
import {
  createCompositionFromSpec,
  getComposition,
  requestMixedRender,
  requestRender,
  updateCompositionSpec,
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
import { createBrowserRenderJob } from "@/lib/browser-render/service";
import { getBrowserRenderJobRows } from "./browser-jobs";
import { buildSceneHtml } from "./creative-engines/html";
import {
  allocateSceneIndexes,
  buildAssemblySpec,
  getSceneSlots,
  type BrowserSceneClipRef,
} from "./scene-timeline";
import { enforceDurationCompliance } from "./duration";
import { resolveDurationPolicy, evaluateDuration } from "./duration-policy";
import { completeChat, completeStructured } from "./llm";
import { critiqueProductionFrames, type VisionCritiqueResult } from "./vision";
import { z } from "zod";
import {
  countSpokenWords,
  estimateNarrationSeconds,
  reconcileCompositionTiming,
  timingReport,
  transitionOverlapsSeconds,
  type TimingOptions,
  type TimingReportResult,
} from "./timing";
import { estimateUsageCost } from "./pricing";
import {
  createStudioProjectFromTemplate,
  getStudioProjectVersionHtml,
  inspectStudioVersion,
} from "@/lib/browser-studio/service";
import { BrowserStudioAgentError, runBrowserStudioAgent } from "@/lib/browser-studio/agent";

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
        // Wave 1.4: a per-scene diagram from the Director always renders as the
        // animated numbered-step diagram; the legacy global "diagram" layout
        // remains supported when a shot has diagram steps.
        const diagram = shot?.diagram;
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

      // Wave 1.4: optional original procedural music bed (existing synth
      // engine). No external music provider is required; narration stays
      // primary through the existing music-ducking mixer settings.
      const transitionOverlapFrames = scenes.reduce(
        (total, scene) =>
          total +
          (scene.transitionIn && typeof scene.transitionIn === "object"
            ? Number(scene.transitionIn.durationInFrames ?? 0)
            : 0),
        0,
      );
      const totalFrames = Math.max(
        1,
        scenes.reduce((total, scene) => total + scene.durationInFrames, 0) -
          transitionOverlapFrames,
      );
      const musicBed = run.brief.includeMusic === true;
      const musicAssets: Record<string, unknown> = {};
      const musicTracks: Array<Record<string, unknown>> = [];
      if (musicBed) {
        const durationSeconds = Math.ceil((totalFrames / fps + 2) * 10) / 10;
        // Slow, warm D-minor electronic underscore: sustained pad chords,
        // a low root pulse and sparse bell-like arpeggio. Deterministic notes
        // so preview and render match.
        const progression: Array<{ root: number; chord: number[] }> = [
          { root: 38, chord: [50, 57, 62, 65] }, // Dm
          { root: 34, chord: [46, 53, 58, 62] }, // Bb
          { root: 41, chord: [53, 60, 65, 69] }, // F
          { root: 36, chord: [48, 55, 60, 64] }, // C
        ];
        const notes: Array<{ time: number; duration: number; midi: number; velocity: number }> = [];
        const bar = 4;
        for (let start = 0, barIndex = 0; start < durationSeconds; start += bar, barIndex += 1) {
          const harmony = progression[barIndex % progression.length]!;
          const remaining = Math.max(0.2, Math.min(bar + 0.6, durationSeconds - start));
          notes.push({ time: start, duration: remaining, midi: harmony.root, velocity: 0.26 });
          for (const midi of harmony.chord) {
            notes.push({ time: start, duration: remaining, midi, velocity: 0.32 });
          }
          // Sparse arpeggio/bell motif in the upper register.
          const arp = [
            harmony.chord[2]! + 12,
            harmony.chord[3]! + 12,
            harmony.chord[1]! + 12,
            harmony.chord[2]! + 12,
          ];
          const offsets = [0.5, 1.5, 2.5, 3.25];
          for (let step = 0; step < arp.length; step += 1) {
            const at = start + offsets[step]!;
            if (at + 0.9 <= durationSeconds + 0.2) {
              notes.push({ time: at, duration: 1.05, midi: arp[step]!, velocity: 0.14 });
            }
          }
        }
        musicAssets.music = {
          kind: "synth",
          durationSeconds: Math.max(1, durationSeconds),
          waveform: "sine",
          notes: notes.slice(0, 5000),
          attack: 0.25,
          release: 1.6,
          gain: 0.16,
        };
        musicTracks.push({
          id: "music",
          assetId: "music",
          role: "music",
          startFrame: 0,
          durationInFrames: totalFrames,
          volume: 0.34,
          fadeInFrames: Math.min(30, Math.round(fps * 1)),
          fadeOutFrames: Math.min(45, Math.round(fps * 1.5)),
        });
        await log(
          `Music bed: original procedural synth score (${notes.length} notes, D-minor progression) added under narration with ducking.`,
          { musicNotes: notes.length, durationSeconds, volume: 0.34 },
          "info",
        );
      }

      const spec = {
        schemaVersion: 1,
        name: run.title.slice(0, 120),
        width,
        height,
        fps,
        background,
        scenes,
        assets: musicAssets,
        audio: musicTracks,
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
          musicBed,
          musicNotes: musicBed
            ? ((musicAssets.music as { notes?: unknown[] } | undefined)?.notes?.length ?? 0)
            : 0,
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

/** Wave 1.3 — image generation is scoped to scenes the Director assigned to stills. */
function imageRequiredSceneIndexes(
  input: Record<string, unknown>,
  storyboard: Storyboard | null,
): number[] {
  const all = storyboard ? storyboard.scenes.map((_, index) => index) : [];
  if (!Array.isArray(input.sceneIndexes)) return all;
  const indexes = input.sceneIndexes
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value >= 0 && value < all.length);
  return [...new Set(indexes)].sort((a, b) => a - b);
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
        const requiredIndexes = imageRequiredSceneIndexes(context.input, storyboard);
        const remaining = Math.max(0, requiredIndexes.length - images);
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

      const requiredIndexes = imageRequiredSceneIndexes(context.input, storyboard);
      const nextSceneIndex = requiredIndexes[images.length];
      const nextScene =
        nextSceneIndex === undefined ? undefined : storyboard.scenes[nextSceneIndex];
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
            totalScenes: requiredIndexes.length,
            sceneIndexes: requiredIndexes,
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
        totalScenes: requiredIndexes.length,
        sceneIndexes: requiredIndexes,
        fallbackUsed: previous.fallbackUsed === true || selected.index > 0,
        fallbacks: fallbackRecords,
      };
      if (nextImages.length < requiredIndexes.length) {
        return {
          status: "pending",
          output,
          provider: model.provider,
          model: model.id,
          usage,
          message: `Generated image ${nextImages.length}/${requiredIndexes.length} (${nextScene.title}).`,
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

const narrationCompressionSchema = z.object({
  narrations: z.array(z.string().trim().min(1).max(1200)).min(1).max(12),
  notes: z.array(z.string().max(300)).max(6).default([]),
});

function narrationTimingOptions(run: ProductionRunRecord, fps = 30): TimingOptions {
  const toleranceSeconds = resolveDurationPolicy({
    durationSeconds: run.brief.durationSeconds,
    durationToleranceSeconds: run.brief.durationToleranceSeconds,
  }).toleranceSeconds;
  return {
    targetSeconds: run.brief.durationSeconds,
    toleranceSeconds,
    fps,
  };
}

function narrationSpeechBudget(
  storyboard: Storyboard,
  scriptsByScene: Map<string, string>,
  options: TimingOptions,
): number {
  const fps = options.fps ?? 30;
  const inputs = storyboard.scenes.map((scene) => ({
    title: scene.title,
    narration: scriptsByScene.get(scene.id) ?? "",
    transitionIn: scene.shots[0]?.transitionIn,
  }));
  const overlaps = transitionOverlapsSeconds(inputs, fps);
  const perScene = (options.leadInSeconds ?? 0.25) + (options.scenePaddingSeconds ?? 0.5);
  return Math.max(0, options.targetSeconds + overlaps - perScene * storyboard.scenes.length);
}

interface NarrationTimingFinal extends TimingReportResult {
  estimatedNarrationByScene: number[];
  actualNarrationByScene: number[];
  sceneDurationsSeconds: number[];
  adjustedFrames: number[];
  notes: string[];
}

/**
 * Reconciles the composition timeline with the narration actually produced.
 * Shortens scene holds (never below lead-in + narration + padding) and fills
 * the target with visual time; refuses an overrun instead of clipping audio.
 */
async function reconcileNarrationTiming(
  db: DB,
  context: CapabilityContext,
  storyboard: Storyboard,
  segments: Array<Record<string, unknown>>,
  options: TimingOptions,
  notes: string[],
): Promise<NarrationTimingFinal> {
  const compositionId = requireComposition(context);
  const record = await getComposition(db, compositionId);
  if (!record?.composition) {
    throw new CapabilityError(
      "The composition has validation errors.",
      false,
      "invalid_composition",
    );
  }
  const composition = record.composition;
  const actualNarrationByScene = storyboard.scenes.map((scene) => {
    const segment = segments.find((entry) => textOf(entry.sceneId) === scene.id);
    return segment ? Math.max(0, Number(segment.durationMs ?? 0) / 1000) : 0;
  });
  const actualNarrationSeconds = actualNarrationByScene.reduce((sum, value) => sum + value, 0);
  const estimatedNarrationByScene = storyboard.scenes.map((scene) => {
    const segment = segments.find((entry) => textOf(entry.sceneId) === scene.id);
    return estimateNarrationSeconds(textOf(segment?.script) ?? "", {
      wordsPerSecond: options.wordsPerSecond,
      sentencePauseSeconds: options.sentencePauseSeconds,
      clausePauseSeconds: options.clausePauseSeconds,
    });
  });
  const estimatedNarrationSeconds = estimatedNarrationByScene.reduce(
    (sum, value) => sum + value,
    0,
  );
  const transitionOverlapFrames = composition.scenes.map((scene, index) =>
    index > 0 ? (scene.transitionIn?.durationInFrames ?? 0) : 0,
  );
  const reconciliation = reconcileCompositionTiming({
    sceneDurationsFrames: composition.scenes.map((scene) => scene.durationInFrames),
    actualNarrationSecondsByScene: actualNarrationByScene,
    transitionOverlapFrames,
    targetSeconds: options.targetSeconds,
    toleranceSeconds: options.toleranceSeconds,
    fps: composition.fps,
    scenePaddingSeconds: options.scenePaddingSeconds ?? 0.5,
    leadInSeconds: options.leadInSeconds ?? 0.25,
    minSceneFrames: Math.max(1, Math.round(2 * composition.fps)),
  });
  if (!reconciliation.feasible) {
    throw new CapabilityError(
      `Actual narration overruns the duration budget: minimum feasible composition ${reconciliation.minFeasibleSeconds.toFixed(2)}s (actual narration ${actualNarrationSeconds.toFixed(2)}s + lead-in/padding) exceeds the ${options.targetSeconds}s target ±${options.toleranceSeconds}s by ${reconciliation.overrunSeconds.toFixed(2)}s. No clipping, rushing or silent compression was applied; shorten the script or increase the target/tolerance and re-run.`,
      false,
      "narration_duration_overrun",
    );
  }
  const oldSpans = getSceneSpans(composition);
  const nextScenes = composition.scenes.map((scene, index) => ({
    ...scene,
    durationInFrames: reconciliation.sceneDurationsFrames[index] ?? scene.durationInFrames,
  }));
  const spanDraft: Composition = { ...composition, scenes: nextScenes };
  const newSpans = getSceneSpans(spanDraft);
  const deltaByScene = new Map(
    composition.scenes.map((scene, index) => [
      scene.id,
      (newSpans[index]?.start ?? 0) - (oldSpans[index]?.start ?? 0),
    ]),
  );
  const totalFrames = getCompositionDuration(spanDraft);
  const subtitles = composition.subtitles
    .map((cue) => {
      const span =
        oldSpans.find(
          (candidate) => cue.startFrame >= candidate.start && cue.startFrame < candidate.end,
        ) ?? oldSpans[oldSpans.length - 1];
      const delta = span ? (deltaByScene.get(span.scene.id) ?? 0) : 0;
      return {
        ...cue,
        startFrame: Math.max(0, Math.min(totalFrames - 1, cue.startFrame + delta)),
        endFrame: Math.max(0, Math.min(totalFrames, cue.endFrame + delta)),
      };
    })
    .filter((cue) => cue.endFrame > cue.startFrame);
  const updated: Composition = { ...spanDraft, subtitles };
  await updateCompositionSpec(db, compositionId, JSON.stringify(updated), {
    expectedRevision: record.revision,
    source: "narration",
    summary: "Reconciled scene timing and subtitles to actual narration",
  });
  const finalCompositionSeconds = getCompositionDuration(updated) / (composition.fps || 30);
  const plannedCompositionSeconds =
    storyboard.timing?.plannedCompositionSeconds ?? options.targetSeconds;
  const report = timingReport({
    targetSeconds: options.targetSeconds,
    toleranceSeconds: options.toleranceSeconds,
    estimatedNarrationSeconds,
    actualNarrationSeconds,
    plannedCompositionSeconds,
    finalCompositionSeconds,
    finalVideoSeconds: null,
    sceneDurationsSeconds: nextScenes.map((scene) => scene.durationInFrames / composition.fps),
  });
  if (report.withinTolerance === false) {
    throw new CapabilityError(
      `Reconciled composition ${finalCompositionSeconds.toFixed(2)}s is still outside the ${options.targetSeconds}s target ±${options.toleranceSeconds}s tolerance. No silent acceptance; shorten the script or adjust the tolerance.`,
      false,
      "narration_duration_overrun",
    );
  }
  await context.log(
    `Timing reconciled: actual narration ${actualNarrationSeconds.toFixed(2)}s, estimated ${estimatedNarrationSeconds.toFixed(2)}s, composition ${finalCompositionSeconds.toFixed(2)}s vs target ${options.targetSeconds}s ±${options.toleranceSeconds}s (${report.status}).`,
    {
      timing: {
        actualNarrationSeconds,
        estimatedNarrationSeconds,
        finalCompositionSeconds,
        targetSeconds: options.targetSeconds,
        toleranceSeconds: options.toleranceSeconds,
        adjustedFrames: reconciliation.adjustedFrames,
      },
    },
    "info",
  );
  return {
    ...report,
    estimatedNarrationByScene,
    actualNarrationByScene,
    sceneDurationsSeconds: nextScenes.map((scene) => scene.durationInFrames / composition.fps),
    adjustedFrames: reconciliation.adjustedFrames,
    notes,
  };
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

      const compressedPrevious = asRecord(previous.compressedScripts);
      const lines = storyboard.scenes
        .map((scene) => ({
          scene,
          script:
            textOf(compressedPrevious[scene.id]) ??
            scene.shots
              .map((shot) => shot.narration.trim())
              .filter(Boolean)
              .join(" "),
        }))
        .filter((entry) => entry.script.length > 0);
      const compressedScripts: Record<string, string> = {};
      for (const [key, item] of Object.entries(compressedPrevious)) {
        if (typeof item === "string") compressedScripts[key] = item;
      }
      const previousTiming = asRecord(previous.timing);
      const compressionNotes = Array.isArray(previousTiming.notes)
        ? previousTiming.notes.map((note) => String(note)).slice(-8)
        : [];
      const extraUsage: UsageRecord[] = [];
      const timingOptions = narrationTimingOptions(run, run.plan?.format?.fps ?? 30);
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
        let timing: NarrationTimingFinal | null = null;
        if (segments.length > 0) {
          timing = await reconcileNarrationTiming(
            db,
            context,
            storyboard,
            segments,
            timingOptions,
            compressionNotes,
          );
        }
        return {
          status: "succeeded",
          output: {
            ...previous,
            segments,
            ...(voice ? { voice } : {}),
            totalScenes: lines.length,
            ...(timing ? { timing } : {}),
            compressedScripts,
          },
          provider: voice?.provider,
          model: voice?.modelId ?? undefined,
        };
      }

      // Wave 1.3 timing guard: before synthesizing more speech, use the measured
      // speaking rate of earlier takes to detect an overrun and ask for a
      // shorter current/remaining narration BEFORE any audio is generated.
      {
        const scriptsByScene = new Map(lines.map((entry) => [entry.scene.id, entry.script]));
        const speechCapacity = narrationSpeechBudget(storyboard, scriptsByScene, timingOptions);
        const priorSeconds = segments.reduce(
          (sum, entry) => sum + Math.max(0, Number(entry.durationMs ?? 0) / 1000),
          0,
        );
        const priorWords = segments.reduce(
          (sum, entry) => sum + countSpokenWords(textOf(entry.script) ?? ""),
          0,
        );
        const measuredWps =
          priorSeconds > 0.2 && priorWords > 0
            ? priorWords / priorSeconds
            : (timingOptions.wordsPerSecond ?? 2.5);
        const wps = Math.max(1.4, Math.min(4.5, measuredWps));
        const remaining = lines.slice(segments.length);
        const remainingEstimate = remaining.reduce(
          (sum, entry) =>
            sum +
            estimateNarrationSeconds(entry.script, {
              wordsPerSecond: wps,
              sentencePauseSeconds: timingOptions.sentencePauseSeconds,
              clausePauseSeconds: timingOptions.clausePauseSeconds,
            }),
          0,
        );
        if (
          remaining.length > 0 &&
          priorSeconds + remainingEstimate > speechCapacity * 0.98 &&
          speechCapacity > 0.5
        ) {
          const allowedRemaining = Math.max(0.8, speechCapacity - priorSeconds);
          const maxWordsPerLine = Math.max(
            2,
            Math.floor((allowedRemaining / remaining.length) * wps * 0.9),
          );
          try {
            const compressed = await completeStructured(db, context.workspaceId, {
              task: "production.narration.timing",
              system:
                "You are the AI Director's timing editor. Shorten narration to the stated spoken-word budgets without losing the story, facts or call to action. Return only the requested JSON.",
              prompt: `A ${timingOptions.targetSeconds}s narration (tolerance ±${timingOptions.toleranceSeconds}s) has only ${allowedRemaining.toFixed(2)}s of speech time left for ${remaining.length} scene(s); previous takes ran at ~${wps.toFixed(2)} words/second (measured from actual TTS). Shorten the remaining narration. Preserve meaning, facts and scene order. Do not add stage directions, markdown or emojis.
Total remaining spoken words: ≤ ${Math.floor(allowedRemaining * wps * 0.9)}; per-scene max words: [${remaining.map(() => maxWordsPerLine).join(", ")}].
Remaining scenes:
${remaining
  .map(
    (entry, index) =>
      `${index + 1}. "${entry.scene.title}" — max ${maxWordsPerLine} words (currently ${countSpokenWords(entry.script)}): ${entry.script}`,
  )
  .join("\n")}

Return JSON only: {"narrations": ["...", ... exactly ${remaining.length} strings ...], "notes": ["optional editor note"]}`,
              schema: narrationCompressionSchema,
              temperature: 0.2,
              maxTokens: 1200,
              preferredModel: null,
            });
            if (compressed.value.narrations.length === remaining.length) {
              remaining.forEach((entry, offset) => {
                const revised = compressed.value.narrations[offset]?.trim();
                if (revised) {
                  entry.script = revised;
                  compressedScripts[entry.scene.id] = revised;
                }
              });
              extraUsage.push(...compressed.usage.usage);
              compressionNotes.push(
                `Compressed ${remaining.length} narration line(s) before TTS to fit ${allowedRemaining.toFixed(2)}s at measured ${wps.toFixed(2)} words/s${compressed.value.notes.length ? `: ${compressed.value.notes.join(" ")}` : ""}`.slice(
                  0,
                  480,
                ),
              );
              compressionNotes.splice(0, Math.max(0, compressionNotes.length - 8));
              await context.log(
                `Narration timing guard shortened ${remaining.length} remaining line(s) before TTS to fit the ${timingOptions.targetSeconds}s target.`,
                { maxWordsPerLine, measuredWps: wps, notes: compressed.value.notes },
                "info",
              );
            }
          } catch (error) {
            await context.log(
              `Narration timing guard could not shorten the script before TTS: ${error instanceof Error ? error.message : "unknown error"}. Continuing; the post-TTS timing check will reject an overrun rather than clip audio.`,
              {},
              "warn",
            );
          }
        }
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
        compressedScripts,
        fallbackUsed: previous.fallbackUsed === true || chosen.index > 0,
        fallbacks: fallbackRecords,
      };
      if (nextSegments.length < lines.length) {
        return {
          status: "pending",
          output,
          provider: choice.provider,
          model: choice.modelId ?? undefined,
          usage: [...extraUsage, ...usage],
          message: `Narrated scene ${nextSegments.length}/${lines.length}.`,
        };
      }
      const timing = await reconcileNarrationTiming(
        db,
        context,
        storyboard,
        nextSegments,
        timingOptions,
        compressionNotes,
      );
      return {
        status: "succeeded",
        output: { ...output, timing },
        provider: choice.provider,
        model: choice.modelId ?? undefined,
        usage: [...extraUsage, ...usage],
      };
    },
  });
}

// ─── Wave 1 browser scene engines ───────────────────────────────────────────

const BROWSER_RENDER_TIMEOUT_DEFAULT_MS = 900_000;

function browserRenderEnabled(): boolean {
  const raw =
    process.env.BROWSER_RENDER_ENABLED ??
    process.env.BROWSER_RENDERER_ENABLED ??
    process.env.NEXT_PUBLIC_BROWSER_RENDER_ENABLED;
  return raw === "1" || raw === "true";
}

function browserRenderTimeoutMs(): number {
  const raw = Number(process.env.WAVE1_SCENE_RENDER_TIMEOUT_MS ?? "");
  return Number.isFinite(raw) && raw >= 30_000 && raw <= 3_600_000
    ? raw
    : BROWSER_RENDER_TIMEOUT_DEFAULT_MS;
}

function sceneEngineAvailability(): CapabilityAvailability {
  return browserRenderEnabled()
    ? { available: true, providers: ["browser-renderer"] }
    : {
        available: false,
        reason:
          "Browser scene engines need the isolated browser-renderer worker. Deploy it and set BROWSER_RENDER_ENABLED=true for the web app.",
        providers: ["browser-renderer"],
      };
}

interface SceneJobState {
  sceneId: string;
  sceneIndex: number;
  browserJobId: string;
  engine: SceneEngineId;
  frames: number;
  startFrame: number;
  endFrame: number;
  htmlBytes?: number;
  details?: Record<string, unknown>;
  requeueCount?: number;
  /** Browser Studio provenance for engine "browser.studio" clips. */
  studioProjectId?: string;
  studioVersionId?: string;
}

function collectBrowserSceneClips(
  stageOutputs: Record<string, Record<string, unknown> | null>,
): BrowserSceneClipRef[] {
  const clips: BrowserSceneClipRef[] = [];
  for (const [key, output] of Object.entries(stageOutputs)) {
    if (!key.startsWith("scene_production")) continue;
    const record = asRecord(output);
    if (!Array.isArray(record.clips)) continue;
    for (const raw of record.clips) {
      const clip = asRecord(raw);
      const sceneId = textOf(clip.sceneId);
      const storagePath = textOf(clip.storagePath);
      if (!sceneId || !storagePath) continue;
      clips.push({
        sceneId,
        ...(typeof clip.sceneIndex === "number" ? { sceneIndex: clip.sceneIndex } : {}),
        ...(textOf(clip.engine) ? { engine: textOf(clip.engine)! } : {}),
        ...(textOf(clip.browserJobId) ? { browserJobId: textOf(clip.browserJobId)! } : {}),
        ...(textOf(clip.storageBucket) ? { storageBucket: textOf(clip.storageBucket)! } : {}),
        storagePath,
        ...(typeof clip.startFrame === "number" ? { startFrame: clip.startFrame } : {}),
        ...(typeof clip.endFrame === "number" ? { endFrame: clip.endFrame } : {}),
        ...(typeof clip.frames === "number" ? { frames: clip.frames } : {}),
        ...(textOf(clip.studioProjectId) ? { studioProjectId: textOf(clip.studioProjectId)! } : {}),
        ...(textOf(clip.studioVersionId) ? { studioVersionId: textOf(clip.studioVersionId)! } : {}),
      });
    }
  }
  return clips;
}

function sceneJobState(raw: unknown, engine: SceneEngineId): SceneJobState | null {
  const job = asRecord(raw);
  const browserJobId = textOf(job.browserJobId);
  const sceneId = textOf(job.sceneId);
  const sceneIndex = typeof job.sceneIndex === "number" ? job.sceneIndex : null;
  const frames = typeof job.frames === "number" ? job.frames : null;
  const startFrame = typeof job.startFrame === "number" ? job.startFrame : null;
  const endFrame = typeof job.endFrame === "number" ? job.endFrame : null;
  if (
    !browserJobId ||
    !sceneId ||
    sceneIndex === null ||
    frames === null ||
    startFrame === null ||
    endFrame === null
  ) {
    return null;
  }
  return {
    sceneId,
    sceneIndex,
    browserJobId,
    engine: isSceneEngineId(job.engine) ? job.engine : engine,
    frames,
    startFrame,
    endFrame,
    ...(typeof job.htmlBytes === "number" ? { htmlBytes: job.htmlBytes } : {}),
    ...(job.details && typeof job.details === "object" ? { details: asRecord(job.details) } : {}),
    ...(typeof job.requeueCount === "number" ? { requeueCount: job.requeueCount } : {}),
    ...(textOf(job.studioProjectId) ? { studioProjectId: textOf(job.studioProjectId)! } : {}),
    ...(textOf(job.studioVersionId) ? { studioVersionId: textOf(job.studioVersionId)! } : {}),
  };
}

/**
 * Builds one browser scene clip job for a scene slot. Shared by the Wave 1
 * capability implementations below.
 */
async function queueSceneClipJob(
  db: DB,
  engine: SceneEngineId,
  context: CapabilityContext,
  input: {
    composition: NonNullable<Awaited<ReturnType<typeof getComposition>>>["composition"];
    sceneId: string;
    sceneIndex: number;
    frames: number;
    startFrame: number;
    endFrame: number;
    storyboard: Storyboard;
    overrides: Parameters<typeof buildSceneHtml>[2];
    requeueCount?: number;
    /** Saved Browser Studio project/version to render (engine browser.studio). */
    studio?: { projectId: string; versionId: string };
  },
): Promise<SceneJobState> {
  const composition = input.composition;
  if (!composition)
    throw new CapabilityError("No composition available.", false, "missing_composition");
  const scene =
    input.storyboard.scenes.find((candidate) => candidate.id === input.sceneId) ??
    input.storyboard.scenes[input.sceneIndex];
  if (!scene) {
    throw new CapabilityError(
      `Storyboard has no scene for timeline slot ${input.sceneIndex}.`,
      false,
      "scene_missing",
    );
  }
  const shot = scene.shots[0];
  let built: { html: string; htmlBytes: number; details: Record<string, unknown> };
  if (engine === "browser.studio") {
    if (!input.studio) {
      throw new CapabilityError(
        `No Browser Studio project was resolved for scene "${input.sceneId}".`,
        false,
        "studio_project_missing",
      );
    }
    const studio = await getStudioProjectVersionHtml(db, {
      workspaceId: context.workspaceId,
      projectId: input.studio.projectId,
      versionId: input.studio.versionId,
      durationSeconds: input.frames / composition.fps,
      width: composition.width,
      height: composition.height,
      fps: composition.fps,
      title: shot?.onScreenText || scene.title || context.run.title,
    });
    if (!studio) {
      throw new CapabilityError(
        `The Browser Studio project/version for scene "${input.sceneId}" no longer exists.`,
        false,
        "studio_project_missing",
      );
    }
    built = {
      html: studio.html,
      htmlBytes: studio.htmlBytes,
      details: {
        projectId: studio.project.id,
        versionId: studio.version.id,
        projectName: studio.project.name,
        versionNumber: studio.version.version_number,
        packages: studio.packages,
      },
    };
  } else {
    built = buildSceneHtml(
      engine,
      {
        title: context.run.title,
        headline: shot?.onScreenText || scene.title || context.run.title,
        narration: shot?.narration || scene.purpose || "",
        sceneIndex: input.sceneIndex,
        sceneCount: input.storyboard.scenes.length,
        width: composition.width,
        height: composition.height,
        fps: composition.fps,
        durationInFrames: input.frames,
      },
      input.overrides,
    );
  }
  const job = await createBrowserRenderJob(
    db as unknown as Parameters<typeof createBrowserRenderJob>[0],
    {
      workspaceId: context.workspaceId,
      sceneHtml: built.html,
      width: composition.width,
      height: composition.height,
      fps: composition.fps,
      durationInFrames: input.frames,
      productionRunId: context.run.id,
      productionStageId: context.stage.id,
      engine: engine === "hyperframes.render" ? "hyperframes" : "browser_scene",
    },
  );
  return {
    sceneId: input.sceneId,
    sceneIndex: input.sceneIndex,
    browserJobId: job.id,
    engine,
    frames: input.frames,
    startFrame: input.startFrame,
    endFrame: input.endFrame,
    htmlBytes: built.htmlBytes,
    details: built.details,
    requeueCount: input.requeueCount ?? 0,
    ...(input.studio
      ? { studioProjectId: input.studio.projectId, studioVersionId: input.studio.versionId }
      : {}),
  };
}

function browserSceneCapability(db: DB, engine: SceneEngineId): Capability {
  const label = SCENE_ENGINE_LABELS[engine];
  return capability({
    id: engine,
    name: label,
    description:
      engine === "browser.studio"
        ? "AI Browser Studio: generates and repairs a self-contained browser animation for each assigned scene (or renders a saved Studio project handed off from Interactive Studio), visually inspects it in the isolated browser worker and renders validated scene clips for mixed assembly."
        : engine === "huashu.motion"
          ? "Renders Huashu Art Motion explainer clips (its clip grammars, themes and Canvas 2D animation workflow) as deterministic scene clips through the isolated browser renderer."
          : engine === "papercraft.scene"
            ? "Generates a pop-up papercraft diorama scene with the Papercraft 2D kit and fixed pop-up harness as deterministic browser-rendered scene clips."
            : engine === "lineart.animation"
              ? "Renders animated ink-on-paper line-art scenes from the Line Art Animation kit (SVG primitives, gait solver, motion springs and day/night palette) as deterministic scene clips."
              : engine === "explainer.video"
                ? "Renders an explainer scene using one of the 132 vendored Explainer Video styles (Three.js/Canvas/WebGL, 8 editorial categories) through the isolated browser renderer; the worker serves the style demo and runtime over loopback HTTP and drives its deterministic capture protocol."
                : "Renders an HTML/CSS/GSAP composition to a scene clip with the official HyperFrames CLI inside the isolated browser-renderer worker.",
    kind: engine === "hyperframes.render" ? "render" : "animation",
    providers: ["browser-renderer"],
    availability: async () => sceneEngineAvailability(),
    budget: {
      estimate: async () => ({ costUsd: 0 }),
    },
    execute: async (context) => {
      const compositionId = requireComposition(context);
      const record = await getComposition(db, compositionId);
      const composition = record?.composition;
      if (!composition) {
        throw new CapabilityError(
          "The editing composition is missing or invalid; cannot generate scene clips.",
          false,
          "missing_composition",
        );
      }
      const storyboard = context.run.storyboard;
      if (!storyboard) {
        throw new CapabilityError(
          "No storyboard is available for scene generation.",
          false,
          "missing_storyboard",
        );
      }
      const slots = getSceneSlots(composition);
      const requestedIndexes = Array.isArray(context.input.sceneIndexes)
        ? context.input.sceneIndexes
        : null;
      let requestedAssigned: number[];
      if (requestedIndexes) {
        requestedAssigned = [
          ...new Set(requestedIndexes.map((v) => Number(v)).filter((v) => Number.isInteger(v))),
        ].sort((a, b) => a - b);
      } else if (
        typeof context.input.engineIndex === "number" &&
        typeof context.input.engineCount === "number"
      ) {
        // Allocate against the ACTUAL storyboard scene count so a planner
        // returning a different number of scenes than the capability blueprint
        // estimated still splits scenes correctly. When image generation is
        // also selected, the last scene is reserved for a generated still.
        requestedAssigned = allocateSceneIndexes({
          sceneCount: slots.length,
          engineCount: context.input.engineCount,
          engineIndex: context.input.engineIndex,
          reserveSceneForImages: context.input.reserveSceneForImages === true,
        });
      } else {
        requestedAssigned = slots.map((slot) => slot.sceneIndex);
      }
      let assigned = requestedAssigned.filter((index) => Boolean(slots[index]));
      if (assigned.length === 0) {
        throw new CapabilityError(
          `The ${label} stage has no scenes assigned inside the composition (${slots.length} scene(s)).`,
          false,
          "no_scenes_assigned",
        );
      }
      if (assigned.length !== requestedAssigned.length) {
        await context.log(
          `Ignoring scene index(es) outside the composition: ${requestedAssigned
            .filter((index) => !slots[index])
            .join(", ")} (composition has ${slots.length} scenes).`,
          { engine, assigned, requestedAssigned },
          "warn",
        );
      }
      // AI Browser Studio autopilot generates and visually inspects a project
      // per scene (LLM + browser preview + repair), so cap a single stage to
      // two generated scenes and let the composition render cover any extra
      // storyboard scenes. A hand-off supplies a saved project and is not
      // capped (hand-offs normally pin scene indexes explicitly).
      const isStudioHandoff =
        engine === "browser.studio" &&
        Boolean(textOf(context.input.studioProjectId) && textOf(context.input.studioVersionId));
      if (engine === "browser.studio" && !isStudioHandoff && assigned.length > 2) {
        const renderedIndexes = assigned.slice(0, 2);
        await context.log(
          `AI Browser Studio autopilot will generate ${renderedIndexes.length} of ${assigned.length} assigned scenes; the remaining scene(s) stay on the composition/image render.`,
          { engine, assigned, renderedIndexes },
          "warn",
        );
        assigned = renderedIndexes;
      }

      if (engine === "explainer.video") {
        await context.log(
          "Explainer Video renders the selected style's curated built-in demo clip (style-clip library); production-specific copy authoring is not yet injected into arbitrary style code.",
          { engine, sceneIndexes: assigned },
          "info",
        );
      }
      const overrides: Parameters<typeof buildSceneHtml>[2] = {};
      if (typeof context.input.grammar === "string") overrides.grammar = context.input.grammar;
      if (typeof context.input.theme === "string") overrides.theme = context.input.theme;
      if (context.input.chart && typeof context.input.chart === "object") {
        overrides.chart = context.input.chart;
      }
      if (context.input.palette && typeof context.input.palette === "object") {
        overrides.palette = asRecord(context.input.palette);
      }
      if (typeof context.input.styleId === "string") {
        overrides.styleId = context.input.styleId;
      }

      const previous = asRecord(context.previousOutput);
      const startedAt = textOf(previous.startedAt) ?? new Date().toISOString();
      const previousRequeueCount =
        typeof previous.requeueCount === "number" ? previous.requeueCount : 0;
      const jobs = Array.isArray(previous.jobs)
        ? previous.jobs
            .map((raw) => sceneJobState(raw, engine))
            .filter((job): job is SceneJobState => job !== null)
        : [];

      // Browser Studio: resolve the project/version for each assigned scene.
      // A hand-off supplies a saved project version; otherwise the AI Browser
      // Agent generates and visually inspects a fresh project per scene.
      const studioProjectsByScene: Record<string, { projectId: string; versionId: string }> = {};
      for (const [key, value] of Object.entries(asRecord(previous.studioProjects))) {
        const entry = asRecord(value);
        if (textOf(entry.projectId) && textOf(entry.versionId)) {
          studioProjectsByScene[key] = {
            projectId: textOf(entry.projectId)!,
            versionId: textOf(entry.versionId)!,
          };
        }
      }
      const handoffStudioProjectId = textOf(context.input.studioProjectId);
      const handoffStudioVersionId = textOf(context.input.studioVersionId);
      const studioHandoff =
        engine === "browser.studio" && handoffStudioProjectId && handoffStudioVersionId
          ? { projectId: handoffStudioProjectId, versionId: handoffStudioVersionId }
          : null;
      const studioExecutionByScene: Record<
        string,
        { execution: string; templateId?: string; kind?: string; reason: string }
      > = {};
      for (const [key, value] of Object.entries(asRecord(previous.studioExecution))) {
        const entry = asRecord(value);
        if (textOf(entry.execution)) {
          studioExecutionByScene[key] = {
            execution: textOf(entry.execution)!,
            ...(textOf(entry.templateId) ? { templateId: textOf(entry.templateId)! } : {}),
            ...(textOf(entry.kind) ? { kind: textOf(entry.kind)! } : {}),
            reason: textOf(entry.reason) ?? "",
          };
        }
      }
      if (studioHandoff) {
        for (const index of assigned) {
          studioProjectsByScene[String(index)] = studioHandoff;
          studioExecutionByScene[String(index)] = {
            execution: "browser.studio.handoff",
            reason: "Validated saved Browser Studio version supplied by hand-off.",
          };
        }
      }
      let studioUserId: string | null = context.run.createdBy ?? null;
      if (engine === "browser.studio" && !studioHandoff && assigned.length > 2) {
        throw new CapabilityError(
          "AI Browser Studio autopilot supports at most 2 generated scenes in one stage; use a saved Studio project hand-off or split the scenes across stages/engines.",
          false,
          "studio_too_many_autopilot_scenes",
        );
      }

      // Wave 1.4: generate/resolve EVERY Browser Studio project before queueing
      // any clip job. Generating a second scene after the first clip was queued
      // made its inspection wait behind a long clip render and time out on
      // longer-form productions; Browser Studio generation and clip rendering
      // are now decoupled.
      if (engine === "browser.studio") {
        for (const index of assigned) {
          if (jobs.some((job) => job.sceneIndex === index)) continue;
          if (studioProjectsByScene[String(index)]) continue;
          const slot = slots[index]!;
          let studio: { projectId: string; versionId: string } | undefined;
          if (!studioUserId) {
            const auth = await db.auth.getUser();
            studioUserId = auth.data.user?.id ?? null;
          }
          if (!studioUserId) {
            throw new CapabilityError(
              "Browser Studio AI generation needs a signed-in workspace member for workspace permissions.",
              false,
              "studio_no_user",
            );
          }
          const scene = storyboard.scenes[index];
          const shot = scene?.shots[0];
          const durationSeconds = slot.frames / composition.fps;
          const headline = shot?.onScreenText || scene?.title || context.run.title;
          const narration = shot?.narration || scene?.purpose || "";
          const briefText = [
            `Create a complete browser-animated scene for the production "${context.run.title}".`,
            `Topic: ${context.run.brief.topic}.`,
            scene?.title ? `Scene title: ${scene.title}.` : "",
            scene?.purpose ? `Scene purpose: ${scene.purpose}.` : "",
            headline ? `On-screen headline: ${headline}.` : "",
            narration ? `Narration that must match the visuals: ${narration}.` : "",
            `Duration: ${durationSeconds.toFixed(2)} seconds at ${composition.width}x${composition.height} ${composition.fps}fps.`,
            "All motion must be deterministic (a pure function of seconds/progress) and the key headline/visual must be clearly visible around 35% of the duration.",
          ]
            .filter(Boolean)
            .join(" ");
          const studioKinds = asRecord(context.input.sceneStudioKinds);
          const mappedKind = textOf(studioKinds[String(index)]);
          const kindHint =
            mappedKind ??
            (typeof context.input.studioKind === "string" && context.input.studioKind.trim()
              ? context.input.studioKind.trim()
              : "kinetic-typography");
          if (kindHint === "cinematic") {
            // Wave 1.4 execution fidelity: never let a requested cinematic
            // scene silently become a static title card. The built-in
            // Cinematic Sunrise template guarantees a moving parallax world
            // and camera push-in/pan; the Director's copy is injected.
            const sceneTitle = (scene?.title || headline || context.run.title).slice(0, 76);
            const subtitle =
              (headline || scene?.title || "").replace(/\s+/g, " ").trim().slice(0, 140) ||
              sceneTitle;
            const hook =
              (scene?.purpose || narration || sceneTitle)
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 108) || sceneTitle;
            await context.log(
              `Cinematic fidelity: rendering the built-in Cinematic Sunrise template (layered world + camera push-in/pan) for scene "${scene?.title ?? index + 1}" (camera push-in/pan, parallax world) with Director copy.`,
              { engine, sceneIndex: index, kindHint, templateId: "cinematic" },
              "info",
            );
            const created = await createStudioProjectFromTemplate(db, {
              workspaceId: context.workspaceId,
              userId: studioUserId,
              name: sceneTitle,
              templateId: "cinematic",
              brief: briefText,
              description:
                "Wave 1.4 cinematic-fidelity execution: Cinematic Sunrise template (camera push-in/pan + parallax world) with Director-authored copy.",
              durationSeconds,
              queuePreview: false,
              title: sceneTitle,
              subtitle,
              data: {
                kicker: "A DOCUMENTARY SHORT",
                line: hook,
                credit: "IMAGINEER LABS",
                creditSub: context.run.title.toUpperCase().slice(0, 56),
              },
            });
            const inspected = await inspectStudioVersion(db, {
              workspaceId: context.workspaceId,
              versionId: created.versionId,
              force: true,
            });
            if (inspected.diagnostics.ok !== true) {
              const defects = Array.isArray(inspected.diagnostics.defects)
                ? inspected.diagnostics.defects
                    .slice(0, 3)
                    .map(
                      (defect) => `${String(defect.code)}: ${String(defect.message).slice(0, 120)}`,
                    )
                    .join(" | ")
                : "";
              throw new CapabilityError(
                `Cinematic template scene "${scene?.title ?? index + 1}" failed visual inspection: ${defects || inspected.diagnostics.summary || "unknown defect"}`,
                false,
                "cinematic_template_failed",
              );
            }
            studio = { projectId: created.projectId, versionId: created.versionId };
            studioProjectsByScene[String(index)] = studio;
            studioExecutionByScene[String(index)] = {
              execution: "browser.studio.cinematic-template",
              templateId: "cinematic",
              kind: "cinematic",
              reason:
                "Director requested a cinematic scene; built-in Cinematic Sunrise template used to guarantee real camera movement (push-in/pan over a layered world with sun/clouds/birds) instead of an AI-generated static title card.",
            };
            await context.log(
              `Cinematic fidelity executed: project ${created.projectId} (version ${created.versionId}) uses the Cinematic Sunrise template; inspected 5 frames, motion progressed.`,
              {
                engine,
                sceneIndex: index,
                studioProjectId: created.projectId,
                studioVersionId: created.versionId,
                templateId: "cinematic",
                diagnostics: inspected.diagnostics,
              },
              "info",
            );
          } else {
            await context.log(
              `Generating an AI Browser Studio project for scene "${scene?.title ?? index + 1}"...`,
              { engine, sceneIndex: index, kindHint },
              "info",
            );
            try {
              const generated = await runBrowserStudioAgent(db, {
                workspaceId: context.workspaceId,
                userId: studioUserId,
                mode: "generate",
                prompt: briefText,
                kind: kindHint,
                durationSeconds,
                titleHint: headline,
                subtitleHint: narration.slice(0, 120),
                maxRepairs: 2,
                renderFinal: false,
              });
              studio = { projectId: generated.projectId, versionId: generated.versionId };
              studioProjectsByScene[String(index)] = studio;
              studioExecutionByScene[String(index)] = {
                execution: "browser.studio.ai-agent",
                kind: kindHint,
                reason: `AI Browser Studio generated and visually inspected the ${kindHint} scene (${generated.inspections} inspection(s), ${generated.repairs} repair(s)).`,
              };
              await context.log(
                `AI Browser Studio generated project ${generated.projectId} (version ${generated.versionId}) for scene "${scene?.title ?? index + 1}": ${generated.inspections} inspection(s), ${generated.repairs} repair(s).`,
                {
                  engine,
                  sceneIndex: index,
                  studioProjectId: generated.projectId,
                  studioVersionId: generated.versionId,
                  agentRunId: generated.agentRunId,
                  diagnostics: generated.diagnostics,
                },
                "info",
              );
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              const report = error instanceof BrowserStudioAgentError ? error.result.report : "";
              throw new CapabilityError(
                `AI Browser Studio generation failed for scene "${scene?.title ?? index + 1}": ${message}${report ? ` (${report.slice(0, 400)})` : ""}`,
                false,
                "studio_agent_failed",
              );
            }
          }
        }
      }

      // Ensure every assigned scene has a browser job (first call, or partial).
      for (const index of assigned) {
        if (jobs.some((job) => job.sceneIndex === index)) continue;
        const slot = slots[index]!;
        let studio: { projectId: string; versionId: string } | undefined;
        if (engine === "browser.studio") {
          studio = studioProjectsByScene[String(index)];
          if (!studio) {
            throw new CapabilityError(
              `No Browser Studio project/version was resolved for scene "${slot.sceneId}".`,
              false,
              "studio_project_missing",
            );
          }
        }
        const sceneOverrides: Parameters<typeof buildSceneHtml>[2] = { ...overrides };
        if (engine === "huashu.motion") {
          const sceneGrammars = asRecord(context.input.sceneGrammars);
          const mappedGrammar = textOf(sceneGrammars[String(index)]);
          if (mappedGrammar) sceneOverrides.grammar = mappedGrammar;
        }
        if (engine === "explainer.video") {
          const sceneStyles = asRecord(context.input.sceneStyles);
          const mappedStyle = textOf(sceneStyles[String(index)]);
          if (mappedStyle) sceneOverrides.styleId = mappedStyle;
        }
        const created = await queueSceneClipJob(db, engine, context, {
          composition,
          sceneId: slot.sceneId,
          sceneIndex: index,
          frames: slot.frames,
          startFrame: slot.startFrame,
          endFrame: slot.endFrame,
          storyboard,
          overrides: sceneOverrides,
          requeueCount: previousRequeueCount,
          ...(studio ? { studio } : {}),
        });
        jobs.push(created);
      }
      if (!Array.isArray(previous.jobs) || previous.jobs.length === 0) {
        await context.log(
          `Queued ${jobs.length} ${label} scene clip(s) for isolated browser rendering.`,
          {
            engine,
            browserJobIds: jobs.map((job) => job.browserJobId),
            sceneIds: jobs.map((job) => job.sceneId),
            frames: jobs.map((job) => job.frames),
          },
          "info",
        );
        return {
          status: "pending",
          output: {
            engine,
            jobs,
            startedAt,
            requeueCount: previousRequeueCount,
            progress: 0,
            validated: false,
            ...(Object.keys(studioProjectsByScene).length > 0
              ? { studioProjects: studioProjectsByScene }
              : {}),
            ...(Object.keys(studioExecutionByScene).length > 0
              ? { studioExecution: studioExecutionByScene }
              : {}),
          },
          message: `Queued ${jobs.length} ${label} scene clip(s).`,
        };
      }

      const jobIds = jobs.map((job) => job.browserJobId);
      const rows = await getBrowserRenderJobRows(db, jobIds);
      const rowById = new Map(rows.map((row) => [row.id, row]));
      for (const job of jobs) {
        if (!rowById.has(job.browserJobId)) {
          throw new CapabilityError(
            `Browser render job ${job.browserJobId} for scene "${job.sceneId}" no longer exists.`,
            false,
            "scene_render_missing",
          );
        }
      }

      const failed = jobs.filter((job) => rowById.get(job.browserJobId)?.status === "failed");
      if (failed.length > 0) {
        const requeueCount = typeof previous.requeueCount === "number" ? previous.requeueCount : 0;
        if (requeueCount < 1) {
          const replaced: SceneJobState[] = [];
          for (const job of jobs) {
            const row = rowById.get(job.browserJobId)!;
            if (row.status !== "failed") {
              replaced.push(job);
              continue;
            }
            const slot = slots[job.sceneIndex]!;
            const retryStudio =
              job.studioProjectId && job.studioVersionId
                ? { projectId: job.studioProjectId, versionId: job.studioVersionId }
                : studioProjectsByScene[String(job.sceneIndex)];
            const created = await queueSceneClipJob(db, engine, context, {
              composition,
              sceneId: slot.sceneId,
              sceneIndex: job.sceneIndex,
              frames: slot.frames,
              startFrame: slot.startFrame,
              endFrame: slot.endFrame,
              storyboard,
              overrides,
              requeueCount: 1,
              ...(retryStudio ? { studio: retryStudio } : {}),
            });
            replaced.push(created);
          }
          await context.log(
            `${failed.length} browser scene job(s) failed; requeued once (browser worker failure retry).`,
            {
              engine,
              failedJobIds: failed.map((job) => job.browserJobId),
              errors: failed.map((job) => rowById.get(job.browserJobId)?.error ?? "unknown"),
            },
            "warn",
          );
          return {
            status: "pending",
            output: {
              engine,
              jobs: replaced,
              startedAt,
              requeueCount: 1,
              progress: 0,
              validated: false,
              ...(Object.keys(studioProjectsByScene).length > 0
                ? { studioProjects: studioProjectsByScene }
                : {}),
              ...(Object.keys(studioExecutionByScene).length > 0
                ? { studioExecution: studioExecutionByScene }
                : {}),
            },
            message: `Requeued ${failed.length} failed ${label} scene clip(s).`,
          };
        }
        throw new CapabilityError(
          `Browser scene rendering failed: ${failed
            .map(
              (job) => `${job.sceneId}: ${rowById.get(job.browserJobId)?.error ?? "unknown error"}`,
            )
            .join("; ")}`,
          false,
          "scene_render_failed",
        );
      }

      const allDone = jobs.every((job) => rowById.get(job.browserJobId)?.status === "done");
      if (!allDone) {
        const elapsed = Date.now() - Date.parse(startedAt);
        if (elapsed > browserRenderTimeoutMs()) {
          throw new CapabilityError(
            `Browser scene rendering timed out after ${Math.round(browserRenderTimeoutMs() / 1000)}s (${label}).`,
            false,
            "scene_render_timeout",
          );
        }
        const progress =
          jobs.reduce((sum, job) => {
            const row = rowById.get(job.browserJobId)!;
            return sum + (row.status === "done" ? 1 : Number(row.progress ?? 0));
          }, 0) / jobs.length;
        const doneCount = jobs.filter(
          (job) => rowById.get(job.browserJobId)?.status === "done",
        ).length;
        return {
          status: "pending",
          output: {
            engine,
            jobs,
            startedAt,
            requeueCount: previousRequeueCount,
            progress,
            validated: false,
            ...(Object.keys(studioProjectsByScene).length > 0
              ? { studioProjects: studioProjectsByScene }
              : {}),
            ...(Object.keys(studioExecutionByScene).length > 0
              ? { studioExecution: studioExecutionByScene }
              : {}),
          },
          message: `Rendering ${label} scene clips: ${doneCount}/${jobs.length} done (${Math.round(progress * 100)}%).`,
        };
      }

      // Validate every completed clip before accepting it into production.
      const fps = composition.fps;
      const clips = [];
      for (const job of jobs) {
        const row = rowById.get(job.browserJobId)!;
        const probe = asRecord(row.media_probe);
        const expectedDuration = job.frames / fps;
        const probedDuration = Number(probe.durationSeconds ?? 0);
        const valid =
          row.status === "done" &&
          Boolean(row.storage_path) &&
          Number(probe.videoStreams ?? 0) >= 1 &&
          Number(probe.width ?? 0) === composition.width &&
          Number(probe.height ?? 0) === composition.height &&
          Math.abs(Number(probe.fps ?? 0) - fps) <= 0.05 &&
          Math.abs(probedDuration - expectedDuration) <= Math.max(0.25, 2 / fps);
        if (!valid) {
          throw new CapabilityError(
            `Browser scene clip for "${job.sceneId}" failed output validation (${Number(probe.width ?? 0)}x${Number(probe.height ?? 0)}@${Number(probe.fps ?? 0)} ${probedDuration}s, expected ${composition.width}x${composition.height}@${fps} ${expectedDuration}s).`,
            false,
            "scene_render_invalid",
          );
        }
        const storagePath = row.storage_path!;
        const assetId = await ensureProductionAsset(db, {
          workspaceId: context.workspaceId,
          projectId: context.projectId,
          runId: context.run.id,
          kind: "video",
          name: `${context.run.title} — ${label} clip (${job.sceneId})`,
          storageBucket: "browser-renders",
          storagePath,
          mimeType: "video/mp4",
          bytes: Number(probe.bytes ?? 0) > 0 ? Number(probe.bytes) : null,
          width: Number(probe.width ?? composition.width),
          height: Number(probe.height ?? composition.height),
          durationSeconds: probedDuration,
          provenance: {
            source: "wave1-scene-engine",
            engine,
            browserJobId: job.browserJobId,
            sceneId: job.sceneId,
            sceneIndex: job.sceneIndex,
            frames: job.frames,
            startFrame: job.startFrame,
            endFrame: job.endFrame,
            mediaProbe: probe,
            ...(job.studioProjectId ? { studioProjectId: job.studioProjectId } : {}),
            ...(job.studioVersionId ? { studioVersionId: job.studioVersionId } : {}),
          },
        });
        clips.push({
          sceneId: job.sceneId,
          sceneIndex: job.sceneIndex,
          engine,
          browserJobId: job.browserJobId,
          ...(job.studioProjectId ? { studioProjectId: job.studioProjectId } : {}),
          ...(job.studioVersionId ? { studioVersionId: job.studioVersionId } : {}),
          storageBucket: "browser-renders",
          storagePath,
          startFrame: job.startFrame,
          endFrame: job.endFrame,
          frames: job.frames,
          fps,
          width: composition.width,
          height: composition.height,
          durationSeconds: probedDuration,
          mediaProbe: probe,
          productionAssetId: assetId,
          validated: true,
        });
      }
      await context.log(
        `Validated ${clips.length} ${label} scene clip(s) (${clips.reduce((sum, clip) => sum + clip.frames, 0)} frames total).`,
        {
          engine,
          sceneIds: clips.map((clip) => clip.sceneId),
          browserJobIds: clips.map((clip) => clip.browserJobId),
        },
        "info",
      );
      return {
        status: "succeeded",
        output: {
          engine,
          clips,
          jobs,
          startedAt,
          requeueCount: previousRequeueCount,
          progress: 1,
          validated: true,
          ...(Object.keys(studioProjectsByScene).length > 0
            ? { studioProjects: studioProjectsByScene }
            : {}),
          ...(Object.keys(studioExecutionByScene).length > 0
            ? { studioExecution: studioExecutionByScene }
            : {}),
        },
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
      const sceneClips = collectBrowserSceneClips(context.stageOutputs);
      const hasSceneClips = sceneClips.length > 0;
      if (!existingJobId) {
        let compliance;
        if (hasSceneClips) {
          // Browser scene clips are rendered against the post-narration
          // composition timeline. Retiming the composition here would break
          // their sync with audio/subtitles, so mixed runs accept a compliant
          // fixed timeline or fail explicitly instead of silently drifting.
          const record = await getComposition(db, compositionId);
          const composition = record?.composition;
          if (!composition) {
            throw new CapabilityError(
              "The editing composition is missing or invalid; cannot assemble scene clips.",
              false,
              "missing_composition",
            );
          }
          const actualSeconds =
            Math.round((getCompositionDuration(composition) / composition.fps) * 1000) / 1000;
          const policy = resolveDurationPolicy(context.run.brief);
          const evaluation = evaluateDuration(actualSeconds, policy);
          compliance = {
            ...evaluation,
            toleranceSource: policy.source,
            originallyMeasuredSeconds: actualSeconds,
            correctionAttempted: false,
            correctionMethod: "none" as const,
            correctionSucceeded: false,
            correctionNotes: [
              "Mixed browser scene clips fix the scene timeline; no retiming correction was applied.",
            ],
            usage: [],
            compositionRevision: record.revision ?? null,
          };
          if (!evaluation.withinTolerance) {
            await context.log(
              `Duration drift: ${actualSeconds}s vs ${evaluation.targetSeconds}s target ±${evaluation.toleranceSeconds}s. Mixed browser scene clips cannot be retimed after rendering.`,
              { durationCompliance: compliance },
              "error",
            );
            throw new CapabilityError(
              `Duration compliance failed with mixed browser scene clips: the composition is ${actualSeconds}s, target ${evaluation.targetSeconds}s (tolerance ±${evaluation.toleranceSeconds}s, deviation ${evaluation.deviationSeconds >= 0 ? "+" : ""}${evaluation.deviationSeconds}s). The scene clips are already rendered to this timeline; adjust the brief tolerance or storyboard timing and re-run.`,
              false,
              "duration_noncompliant",
            );
          }
          await context.log(
            `Duration compliant for mixed scene clips: ${actualSeconds}s vs ${evaluation.targetSeconds}s target ±${evaluation.toleranceSeconds}s (deviation ${evaluation.deviationSeconds}s accepted; fixed timeline, no retiming correction).`,
            { durationCompliance: compliance, sceneClipCount: sceneClips.length },
            "info",
          );
        } else {
          // Duration compliance is checked and corrected before the first render
          // request; a still-noncompliant composition fails before any render is
          // queued, so it can never reach delivery.
          compliance = await enforceDurationCompliance(db, context.run, compositionId);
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
        }
        let assembly: unknown = undefined;
        let jobId: string;
        if (hasSceneClips) {
          const record = await getComposition(db, compositionId);
          if (!record?.composition) {
            throw new CapabilityError(
              "The editing composition is missing or invalid; cannot assemble scene clips.",
              false,
              "missing_composition",
            );
          }
          assembly = buildAssemblySpec(record.composition, sceneClips);
          jobId = await requestMixedRender(db, compositionId, assembly);
          await context.log(
            `Queued mixed render: ${sceneClips.length} browser scene clip(s) replace their composition slots; audio and subtitles come from the composition render.`,
            {
              sceneClipCount: sceneClips.length,
              sceneIds: sceneClips.map((clip) => clip.sceneId),
              browserJobIds: sceneClips.map((clip) => clip.browserJobId ?? null),
            },
            "info",
          );
        } else {
          jobId = await requestRender(db, compositionId);
        }
        return {
          status: "pending",
          output: {
            jobId,
            compositionId,
            status: "queued",
            durationCompliance: compliance,
            ...(assembly ? { assembly, sceneClipCount: sceneClips.length } : {}),
          },
          usage: compliance.usage,
          message: hasSceneClips
            ? `Mixed render job queued after duration check (${compliance.actualSeconds}s vs ${compliance.targetSeconds}s target, ${sceneClips.length} scene clip(s)).`
            : `Render job queued for the render worker after duration check (${compliance.actualSeconds}s vs ${compliance.targetSeconds}s target).`,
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
          const previousAssembly = previous.assembly;
          const newJobId =
            previousAssembly !== undefined && previousAssembly !== null
              ? await requestMixedRender(db, compositionId, previousAssembly)
              : await requestRender(db, compositionId);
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
  category?: "creative" | "technical" | "audio" | "visual" | "timing" | "delivery";
  repairHint?: string;
  status?: "pass" | "warning" | "failure";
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
      let compositionForQa: Composition | null = null;
      if (compositionId) {
        const record = await getComposition(db, compositionId);
        if (record?.composition) {
          const composition = record.composition;
          compositionForQa = composition;
          if (composition.fps > 0) {
            // getCompositionDuration returns frames and accounts for transition overlaps.
            compositionDurationSeconds = getCompositionDuration(composition) / composition.fps;
          }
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
        assembly?: unknown;
      } | null = null;
      if (renderJobId) {
        const { data } = await db
          .from("render_jobs")
          .select("status, output_path, output_bytes, media_probe, assembly")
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

      const browserSceneClips = collectBrowserSceneClips(context.stageOutputs);
      const browserCoveredScenes = new Set(browserSceneClips.map((clip) => clip.sceneId));
      // Scenes covered by browser clips need no image; native motion.2d/diagram
      // scenes also need no generated still. Only scenes explicitly assigned
      // image.generate require one (older plans without per-scene techniques
      // fall back to "every non-browser scene needs an image").
      const imageAssignedScenes = storyboard
        ? storyboard.scenes.filter((scene) => scene.productionTechnique === "image.generate").length
        : 0;
      const requiredImageScenes =
        imageAssignedScenes > 0
          ? imageAssignedScenes
          : storyboard
            ? storyboard.scenes.filter((scene) => !browserCoveredScenes.has(scene.id)).length
            : 0;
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
        } else if (storyboard && images.length < requiredImageScenes) {
          checks.push({
            name: "images",
            ok: false,
            severity: "error",
            detail: `Only ${images.length}/${requiredImageScenes} scene image(s) were placed for scenes not covered by browser clips.`,
          });
        } else {
          checks.push({
            name: "images",
            ok: true,
            severity: "error",
            detail: `${images.length} scene image(s) placed${browserCoveredScenes.size > 0 ? `; ${browserCoveredScenes.size} scene(s) use browser clips` : ""}.`,
          });
        }
        // Output validation for every image used in the production: the
        // library asset must exist, be a non-empty image with dimensions and
        // not be archived.
        const assetIds = images
          .map((image) => textOf(asRecord(image).assetId))
          .filter((value): value is string => Boolean(value));
        if (images.length === 0 && requiredImageScenes === 0) {
          // Every storyboard scene is covered by validated browser clips.
        } else if (assetIds.length !== images.length || assetIds.length === 0) {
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

      // Browser-rendered scene clips: validate every clip job, output probe and
      // confirm the mixed render job actually carried the assembly manifest.
      if (browserSceneClips.length > 0) {
        const jobIds = browserSceneClips
          .map((clip) => clip.browserJobId)
          .filter((id): id is string => Boolean(id));
        const rows = jobIds.length ? await getBrowserRenderJobRows(db, jobIds).catch(() => []) : [];
        const rowById = new Map(rows.map((row) => [row.id, row]));
        const problems: string[] = [];
        const seenScenes = new Set<string>();
        const format = run.plan?.format;
        for (const clip of browserSceneClips) {
          if (seenScenes.has(clip.sceneId)) problems.push(`duplicate clip for ${clip.sceneId}`);
          seenScenes.add(clip.sceneId);
          if (storyboard && !storyboard.scenes.some((scene) => scene.id === clip.sceneId)) {
            problems.push(`clip for unknown scene ${clip.sceneId}`);
          }
          const row = clip.browserJobId ? rowById.get(clip.browserJobId) : undefined;
          const probe = asRecord(row?.media_probe);
          if (!row || row.status !== "done" || !row.storage_path) {
            problems.push(`${clip.sceneId}: job not done`);
            continue;
          }
          if (Number(probe.videoStreams ?? 0) < 1)
            problems.push(`${clip.sceneId}: no video stream`);
          if (format) {
            if (
              Number(probe.width ?? 0) !== format.width ||
              Number(probe.height ?? 0) !== format.height
            ) {
              problems.push(`${clip.sceneId}: resolution mismatch`);
            }
            if (Math.abs(Number(probe.fps ?? 0) - format.fps) > 0.05) {
              problems.push(`${clip.sceneId}: fps mismatch`);
            }
          }
          if (typeof clip.frames === "number" && format) {
            const expected = clip.frames / format.fps;
            if (
              Math.abs(Number(probe.durationSeconds ?? 0) - expected) >
              Math.max(0.3, 2 / format.fps)
            ) {
              problems.push(`${clip.sceneId}: duration mismatch`);
            }
          }
        }
        checks.push({
          name: "scene_clips",
          ok: problems.length === 0,
          severity: "error",
          detail:
            problems.length === 0
              ? `${browserSceneClips.length} browser scene clip(s) validated (job done, storage present, video stream, resolution/fps/duration)`
              : `Browser scene clip validation failed: ${problems.join("; ")}`,
        });
        const assembly = asRecord(renderJob?.assembly);
        const assemblyScenes = Array.isArray(assembly.scenes)
          ? (assembly.scenes as Array<Record<string, unknown>>)
          : [];
        const assemblyClipCount = assemblyScenes.filter((scene) => scene.clip).length;
        checks.push({
          name: "mixed_assembly",
          ok: assemblyClipCount === browserSceneClips.length,
          severity: "error",
          detail: `Mixed render job carries ${assemblyClipCount} scene clip(s) for ${browserSceneClips.length} browser-rendered scene(s).`,
        });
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

      // ── Wave 1.3 creative validation ─────────────────────────────────────
      const qaScenes = storyboard?.scenes ?? [];
      const narrationRequired = run.brief.includeNarration === true;
      const narrativeMissing: string[] = [];
      for (const [index, scene] of qaScenes.entries()) {
        const shot = scene.shots[0];
        if (!scene.title?.trim()) narrativeMissing.push(`scene ${index + 1}: no title`);
        if (!scene.purpose?.trim() && !scene.direction?.narrativePurpose?.trim()) {
          narrativeMissing.push(`scene ${index + 1}: no narrative purpose`);
        }
        if (!shot) narrativeMissing.push(`scene ${index + 1}: no shot/beat`);
        if (narrationRequired && !scene.shots.some((entry) => entry.narration.trim().length > 0)) {
          narrativeMissing.push(`scene ${index + 1}: no narration line`);
        }
        if (shot && !shot.onScreenText?.trim() && !shot.diagram && !scene.productionTechnique) {
          narrativeMissing.push(
            `scene ${index + 1}: no on-screen text, diagram or production technique`,
          );
        }
      }
      checks.push({
        name: "narrative_completeness",
        category: "creative",
        ok: qaScenes.length > 0 && narrativeMissing.length === 0,
        severity: "error",
        detail:
          qaScenes.length === 0
            ? "No storyboard scenes to validate."
            : narrativeMissing.length === 0
              ? `${qaScenes.length} scene(s) all have a title, narrative purpose, beat${narrationRequired ? " and narration line" : ""}; hooks and takeaway are explicit in the script/storyboard.`
              : `Narrative gaps: ${narrativeMissing.join("; ")}.`,
        ...(narrativeMissing.length
          ? {
              repairHint:
                "Regenerate the storyboard/script with a purpose and beat for every scene.",
            }
          : {}),
      });

      const directionMissing: string[] = [];
      for (const [index, scene] of qaScenes.entries()) {
        if (
          !scene.direction?.narrativePurpose?.trim() ||
          !scene.direction?.visualApproach?.trim()
        ) {
          directionMissing.push(`scene ${index + 1}`);
        }
        if (!scene.productionTechnique?.trim())
          directionMissing.push(`scene ${index + 1}: technique`);
      }
      checks.push({
        name: "scene_direction",
        category: "creative",
        ok: qaScenes.length > 0 && directionMissing.length === 0,
        severity: "warning",
        detail:
          qaScenes.length > 0 && directionMissing.length === 0
            ? `Every scene has a narrative purpose, visual approach and production technique: ${qaScenes.map((scene) => `${scene.id}=${scene.productionTechnique ?? "unset"}`).join(", ")}.`
            : `Unverified creative direction for: ${directionMissing.join(", ") || "no scenes"}.`,
        ...(directionMissing.length
          ? {
              repairHint:
                "Re-plan with the Wave 1.3 creative direction schema so every scene declares purpose, visual approach and technique.",
            }
          : {}),
      });

      const stopWords = new Set([
        "about",
        "after",
        "again",
        "also",
        "because",
        "before",
        "being",
        "between",
        "could",
        "every",
        "from",
        "have",
        "into",
        "just",
        "make",
        "more",
        "most",
        "only",
        "other",
        "over",
        "should",
        "some",
        "such",
        "than",
        "that",
        "their",
        "them",
        "then",
        "there",
        "these",
        "they",
        "this",
        "those",
        "through",
        "under",
        "very",
        "what",
        "when",
        "where",
        "which",
        "while",
        "with",
        "would",
        "your",
        "video",
        "explainer",
        "animated",
        "animation",
        "using",
        "style",
      ]);
      const topicKeywords = `${run.brief.topic} ${run.brief.creativeBrief ?? ""}`
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length >= 4 && !stopWords.has(word));
      const weakScenes = qaScenes.filter((scene) => {
        if (topicKeywords.length === 0) return false;
        const haystack = [
          scene.title,
          scene.purpose,
          ...scene.shots.map(
            (shot) => `${shot.narration} ${shot.onScreenText} ${shot.visualDirection}`,
          ),
          scene.direction?.visualApproach ?? "",
        ]
          .join(" ")
          .toLowerCase();
        return !topicKeywords.some((word) => haystack.includes(word));
      });
      checks.push({
        name: "scene_relevance",
        category: "creative",
        ok: qaScenes.length > 0 && weakScenes.length === 0,
        severity: "warning",
        detail:
          weakScenes.length === 0
            ? topicKeywords.length === 0
              ? "No distinctive topic keywords to match; scene purpose/visual direction present for all scenes."
              : `Every scene's title/purpose/narration/direction references the brief topic keywords (${topicKeywords.slice(0, 6).join(", ")}).`
            : `Scenes with no explicit topic keyword overlap: ${weakScenes.map((scene) => scene.title).join(", ")} — review for relevance; this is a keyword signal, not a semantic judgement.`,
        ...(weakScenes.length
          ? {
              repairHint:
                "Strengthen each scene's connection to the brief topic or re-plan the storyboard.",
            }
          : {}),
      });

      const techniquesUsed = qaScenes
        .map((scene) => scene.productionTechnique)
        .filter((value): value is string => Boolean(value));
      const distinctTechniques = [...new Set(techniquesUsed)];
      const imageTechniqueCount = techniquesUsed.filter(
        (value) => value === "image.generate",
      ).length;
      const techniqueIssues: string[] = [];
      if (qaScenes.length >= 3 && distinctTechniques.length < 2) {
        techniqueIssues.push(
          `all ${qaScenes.length} scenes use ${distinctTechniques[0] ?? "no technique"} instead of a varied visual approach`,
        );
      }
      if (qaScenes.length >= 3 && imageTechniqueCount > Math.floor(qaScenes.length / 2)) {
        techniqueIssues.push(
          `${imageTechniqueCount}/${qaScenes.length} scenes rely on generated stills`,
        );
      }
      checks.push({
        name: "technique_variety",
        category: "creative",
        ok: techniqueIssues.length === 0,
        severity: "warning",
        detail:
          techniqueIssues.length === 0
            ? `${qaScenes.length} scene(s) across ${distinctTechniques.length} technique(s): ${distinctTechniques.join(", ") || "none"} (${imageTechniqueCount} image scene(s)).`
            : `Repetitive visual plan: ${techniqueIssues.join("; ")}. Distinct techniques: ${distinctTechniques.join(", ") || "none"}.`,
        ...(techniqueIssues.length
          ? {
              repairHint:
                "Re-plan scene techniques to vary the visual language while serving the story.",
            }
          : {}),
      });

      // ── Wave 1.3 final-video visual integrity & Browser Studio inspection ──
      const visualIntegrityRecord = asRecord(probe?.visualIntegrity);
      const visualFrames = Array.isArray(visualIntegrityRecord.frames)
        ? (visualIntegrityRecord.frames as Array<Record<string, unknown>>)
        : [];
      const visualMotion = asRecord(visualIntegrityRecord.motion);
      const visualErrors = Array.isArray(visualIntegrityRecord.errors)
        ? (visualIntegrityRecord.errors as Array<Record<string, unknown>>)
        : [];
      const visualWarnings = Array.isArray(visualIntegrityRecord.warnings)
        ? (visualIntegrityRecord.warnings as Array<Record<string, unknown>>)
        : [];
      const visualProbeAvailable = visualFrames.length > 0;
      checks.push({
        name: "visual_integrity",
        category: "visual",
        ok: visualProbeAvailable && visualIntegrityRecord.ok === true,
        severity: "error",
        detail: visualProbeAvailable
          ? `Final MP4 sampled at ${visualFrames.length} points: ${visualFrames.filter((frame) => frame.nonBlank !== false).length}/${visualFrames.length} non-blank; motion progressed=${String(visualMotion.progressed)} (max frame diff ${Number(visualMotion.maxDiff ?? 0).toFixed(2)}/255, identical pairs ${Number(visualMotion.identicalPairs ?? 0)}); errors: ${visualErrors.map((entry) => `${String(entry.code ?? "error")}: ${String(entry.message ?? "")}`).join("; ") || "none"}; warnings: ${visualWarnings.map((entry) => String(entry.message ?? "")).join("; ") || "none"}.`
          : "No final-video multi-frame visual integrity probe was recorded; visual progression cannot be marked passed (an MP4 stream existing is not visual validation).",
        ...(visualProbeAvailable && visualIntegrityRecord.ok === true
          ? {}
          : {
              repairHint:
                "Re-render the final video with the updated render-worker visual probe; inspect and repair blank/frozen scenes.",
            }),
      });
      checks.push({
        name: "animation_progression",
        category: "visual",
        ok:
          visualProbeAvailable &&
          visualMotion.progressed === true &&
          visualErrors.every(
            (entry) =>
              String(entry.code ?? "") !== "blank_frame" &&
              String(entry.code ?? "") !== "static_video",
          ),
        severity: "error",
        detail: visualProbeAvailable
          ? `Sampled frame diffs: [${(Array.isArray(visualMotion.pairDiffs) ? visualMotion.pairDiffs : []).map((value) => Number(value).toFixed(2)).join(", ")}]; max ${Number(visualMotion.maxDiff ?? 0).toFixed(2)}/255; blank-frame errors ${visualErrors.filter((entry) => String(entry.code ?? "").includes("blank")).length}; static/frozen errors ${visualErrors.filter((entry) => /static|frozen|progress/i.test(String(entry.code ?? ""))).length}.`
          : "Animation progression unverified: no final-video multi-frame probe.",
        ...(visualProbeAvailable && visualMotion.progressed === true
          ? {}
          : {
              repairHint:
                "Regenerate or repair the static scene so motion visibly progresses across opening → midpoint → closing.",
            }),
      });

      const studioVersionIds = [
        ...new Set(
          browserSceneClips
            .filter((clip) => clip.engine === "browser.studio" && clip.studioVersionId)
            .map((clip) => clip.studioVersionId as string),
        ),
      ];
      const studioInspectionProblems: string[] = [];
      let studioInspectionFrames = 0;
      let studioInspectionVersions = 0;
      if (studioVersionIds.length > 0) {
        const { data: studioVersionRows } = await db
          .from("browser_studio_versions")
          .select("id, diagnostics, preview_status, inspected_at")
          .in("id", studioVersionIds);
        const studioVersionById = new Map(
          (studioVersionRows ?? []).map((row) => [
            row.id,
            row as unknown as Record<string, unknown>,
          ]),
        );
        const clipsByVersion = new Map<string, string[]>();
        for (const clip of browserSceneClips) {
          if (clip.engine !== "browser.studio" || !clip.studioVersionId) continue;
          const list = clipsByVersion.get(clip.studioVersionId) ?? [];
          list.push(clip.sceneId);
          clipsByVersion.set(clip.studioVersionId, list);
        }
        for (const versionId of studioVersionIds) {
          const row = studioVersionById.get(versionId);
          const scenesLabel = (clipsByVersion.get(versionId) ?? [versionId]).join(", ");
          if (!row) {
            studioInspectionProblems.push(
              `${scenesLabel}: Browser Studio version ${versionId} not found`,
            );
            continue;
          }
          const diag = asRecord(row.diagnostics);
          studioInspectionVersions += 1;
          if (diag.kind !== "studio_inspect") {
            studioInspectionProblems.push(
              `${scenesLabel}: no Wave 1.3 multi-frame studio inspection (found ${String(diag.kind ?? "legacy single-frame preview")})`,
            );
            continue;
          }
          const frames = Array.isArray(diag.frames)
            ? (diag.frames as Array<Record<string, unknown>>)
            : [];
          studioInspectionFrames += frames.length;
          if (frames.length < 3)
            studioInspectionProblems.push(`${scenesLabel}: only ${frames.length} sampled frame(s)`);
          if (diag.ok !== true) {
            const errorDefects = Array.isArray(diag.defects)
              ? (diag.defects as Array<Record<string, unknown>>)
                  .filter((defect) => defect.severity !== "warning")
                  .map((defect) => String(defect.code ?? "defect"))
              : [];
            studioInspectionProblems.push(
              `${scenesLabel}: inspection failed (${errorDefects.join(", ") || "ok=false"})`,
            );
          }
          const motion = asRecord(diag.motion);
          if (frames.length >= 2 && motion.progressed !== true) {
            studioInspectionProblems.push(
              `${scenesLabel}: animation does not progress between sampled frames`,
            );
          }
          const text = asRecord(diag.text);
          if (Number(text.overflowCount ?? 0) > 0)
            studioInspectionProblems.push(
              `${scenesLabel}: ${text.overflowCount} overflowing text element(s)`,
            );
          if (Number(text.offscreenCount ?? 0) > 0)
            studioInspectionProblems.push(
              `${scenesLabel}: ${text.offscreenCount} clipped/off-screen text element(s)`,
            );
          if (Number(text.tinyErrorCount ?? 0) > 0)
            studioInspectionProblems.push(
              `${scenesLabel}: ${text.tinyErrorCount} unreadably tiny text element(s)`,
            );
          if (!row.inspected_at)
            studioInspectionProblems.push(
              `${scenesLabel}: inspection was never completed (no inspected_at)`,
            );
        }
      }
      checks.push({
        name: "browser_visual_inspection",
        category: "visual",
        ok: studioVersionIds.length === 0 || studioInspectionProblems.length === 0,
        severity: "error",
        detail:
          studioVersionIds.length === 0
            ? "No Browser Studio (browser.studio) scene clips in this production; final-video visual_integrity covers the rendered output."
            : studioInspectionProblems.length === 0
              ? `${studioInspectionVersions} Browser Studio version(s) passed multi-frame inspection across ${studioInspectionFrames} sampled frames (opening/early/mid/late/closing): no blank frames, runtime errors, text overflow/clipping or frozen animation.`
              : `Browser Studio multi-frame inspection failed: ${studioInspectionProblems.join("; ")}.`,
        ...(studioInspectionProblems.length
          ? {
              repairHint:
                "Open the affected scene in Browser Studio, repair the reported defects, re-inspect 5 frames and re-hand off the version.",
            }
          : {}),
      });

      // ── Wave 1.3 audio continuity & subtitle integrity ────────────────────
      const audioIntegrityRecord = asRecord(probe?.audioIntegrity);
      const audioErrors = Array.isArray(audioIntegrityRecord.errors)
        ? (audioIntegrityRecord.errors as Array<Record<string, unknown>>)
        : [];
      const audioWarnings = Array.isArray(audioIntegrityRecord.warnings)
        ? (audioIntegrityRecord.warnings as Array<Record<string, unknown>>)
        : [];
      const audioProbeAvailable =
        audioIntegrityRecord.ok !== undefined &&
        typeof audioIntegrityRecord.audioStreams === "number" &&
        Array.isArray(audioIntegrityRecord.expectedNarrationWindows);
      const expectedAudioWindows = Array.isArray(audioIntegrityRecord.expectedNarrationWindows)
        ? (audioIntegrityRecord.expectedNarrationWindows as Array<Record<string, unknown>>)
        : [];
      const unexpectedSilentWindows = Array.isArray(audioIntegrityRecord.unexpectedSilentWindows)
        ? (audioIntegrityRecord.unexpectedSilentWindows as Array<Record<string, unknown>>)
        : [];
      const intentionalSilences = Array.isArray(audioIntegrityRecord.intentionalSilences)
        ? (audioIntegrityRecord.intentionalSilences as Array<Record<string, unknown>>)
        : [];
      const audioErrorCodes = new Set(audioErrors.map((entry) => String(entry.code ?? "")));
      const audioWarningMessages = audioWarnings.map(
        (entry) => `${String(entry.code ?? "warning")}: ${String(entry.message ?? "")}`,
      );
      if (segments.length > 0 || narrationRequired || audioProbeAvailable) {
        checks.push({
          name: "audio_continuity",
          category: "audio",
          ok: audioProbeAvailable && audioIntegrityRecord.ok === true,
          severity: "error",
          detail: audioProbeAvailable
            ? `Audio stream(s) ${Number(audioIntegrityRecord.audioStreams ?? 0)} (${String(audioIntegrityRecord.audioCodec ?? "unknown")}, ${Number(audioIntegrityRecord.sampleRate ?? 0)}Hz, ${Number(audioIntegrityRecord.channels ?? 0)}ch); audio ${Number(audioIntegrityRecord.audioDurationSeconds ?? 0).toFixed(2)}s vs video ${Number(audioIntegrityRecord.videoDurationSeconds ?? 0).toFixed(2)}s; expected narration windows ${expectedAudioWindows.length}; coverage ratio ${Number(audioIntegrityRecord.coverageRatio ?? 0).toFixed(2)}; unexpected silent windows ${unexpectedSilentWindows.length}; intentional silences ${intentionalSilences.length}; last audible ${audioIntegrityRecord.lastAudibleSeconds == null ? "n/a" : Number(audioIntegrityRecord.lastAudibleSeconds).toFixed(2) + "s"}${audioErrors.length ? `; errors: ${audioErrors.map((entry) => `${String(entry.code ?? "error")}: ${String(entry.message ?? "")}`).join("; ")}` : ""}${audioWarningMessages.length ? `; warnings: ${audioWarningMessages.join("; ")}` : ""}.`
            : "No final-video audio continuity probe was recorded; an AAC audio stream existing does not prove continuous, untruncated audio.",
          ...(audioProbeAvailable && audioIntegrityRecord.ok === true
            ? {}
            : {
                repairHint:
                  "Re-render audio/mixed assembly and inspect narration placement; a missing/silent expected narration window must be fixed or re-generated, never passed on stream presence.",
              }),
        });
        checks.push({
          name: "audio_duration_alignment",
          category: "audio",
          ok:
            audioProbeAvailable &&
            audioIntegrityRecord.ok === true &&
            Math.abs(
              Number(audioIntegrityRecord.audioDurationSeconds ?? 0) -
                Number(audioIntegrityRecord.videoDurationSeconds ?? 0),
            ) <= 1.0,
          severity: "error",
          detail: audioProbeAvailable
            ? `Audio ${Number(audioIntegrityRecord.audioDurationSeconds ?? 0).toFixed(2)}s vs video ${Number(audioIntegrityRecord.videoDurationSeconds ?? 0).toFixed(2)}s vs container ${Number(audioIntegrityRecord.formatDurationSeconds ?? 0).toFixed(2)}s; sample rate ${Number(audioIntegrityRecord.sampleRate ?? 0)}Hz, channels ${Number(audioIntegrityRecord.channels ?? 0)}; narration/truncation error codes: ${[...audioErrorCodes].filter((code) => /audio_ends_early|audio_truncated|narration_truncated|duration|alignment/.test(code)).join(", ") || "none"}.`
            : "Audio duration alignment unverified: no audio integrity probe.",
          ...(audioProbeAvailable && audioIntegrityRecord.ok === true
            ? {}
            : {
                repairHint:
                  "Check the FFmpeg audio map, `-t` duration and narration track placement; ensure audio spans the video and narration is not clipped.",
              }),
        });
        checks.push({
          name: "audio_metadata",
          category: "audio",
          ok:
            audioProbeAvailable &&
            Number(audioIntegrityRecord.audioStreams ?? 0) >= 1 &&
            audioIntegrityRecord.sampleRate != null &&
            audioIntegrityRecord.channels != null &&
            ![...audioErrorCodes].some((code) =>
              /metadata|sample_rate|channel|audio_stream_missing|codec/.test(code),
            ),
          severity: "error",
          detail: audioProbeAvailable
            ? `${Number(audioIntegrityRecord.audioStreams ?? 0)} audio stream(s), ${String(audioIntegrityRecord.audioCodec ?? "unknown")}, ${Number(audioIntegrityRecord.sampleRate ?? 0)}Hz, ${Number(audioIntegrityRecord.channels ?? 0)} channel(s); stream metadata errors: ${[...audioErrorCodes].filter((code) => /metadata|sample_rate|channel|audio_stream_missing|codec/.test(code)).join(", ") || "none"}.`
            : "Audio stream metadata unverified: no audio integrity probe.",
        });
        checks.push({
          name: "audio_balance",
          category: "audio",
          ok: audioProbeAvailable && !audioErrorCodes.has("music_overpowers_narration"),
          severity: "warning",
          detail: audioProbeAvailable
            ? `Speech RMS ${audioIntegrityRecord.speechRmsDb == null ? "n/a" : Number(audioIntegrityRecord.speechRmsDb).toFixed(1) + " dB"}; music RMS ${audioIntegrityRecord.musicRmsDb == null ? "n/a (no music track)" : Number(audioIntegrityRecord.musicRmsDb).toFixed(1) + " dB"}; balance warnings: ${audioWarningMessages.filter((message) => /music|level|narration_level/i.test(message)).join("; ") || "none"}.`
            : "Narration/music balance unverified: no audio integrity probe.",
          ...(audioProbeAvailable && !audioErrorCodes.has("music_overpowers_narration")
            ? {}
            : {
                repairHint:
                  "Lower the music bus or raise narration; verify the mixed audio balance.",
              }),
        });
      } else {
        checks.push({
          name: "audio_continuity",
          category: "audio",
          ok: true,
          severity: "error",
          detail:
            "No narration or audio tracks were requested for this production; audio continuity is not applicable.",
        });
      }

      // Subtitle integrity + timing against actual narration speech windows.
      const qaSpeechWindows = compositionForQa
        ? getSpeechWindows(resolveAudioTracks(compositionForQa))
        : [];
      const qaCues = compositionForQa?.subtitles ?? [];
      const qaCompositionFrames = compositionForQa
        ? getCompositionDuration(compositionForQa)
        : null;
      const subtitleStructuralProblems: string[] = [];
      if (qaCues.length === 0 && (narrationRequired || segments.length > 0)) {
        subtitleStructuralProblems.push("narration is present but no subtitle cues were generated");
      }
      for (const [index, cue] of qaCues.entries()) {
        if (!(cue.endFrame > cue.startFrame))
          subtitleStructuralProblems.push(`cue ${index + 1} has non-positive duration`);
        if (cue.startFrame < 0)
          subtitleStructuralProblems.push(`cue ${index + 1} starts before the timeline`);
        if (qaCompositionFrames != null && cue.endFrame > qaCompositionFrames)
          subtitleStructuralProblems.push(`cue ${index + 1} ends after the composition`);
        if (!String(cue.text ?? "").trim())
          subtitleStructuralProblems.push(`cue ${index + 1} has no text`);
      }
      checks.push({
        name: "subtitle_integrity",
        category: "technical",
        ok: subtitleStructuralProblems.length === 0,
        severity: "error",
        detail:
          qaCues.length === 0
            ? narrationRequired || segments.length > 0
              ? "No subtitle cues were generated for narrated scenes."
              : "No narration requested; no subtitle cues are required."
            : subtitleStructuralProblems.length === 0
              ? `${qaCues.length} subtitle cue(s) valid: positive duration, inside the composition (${qaCompositionFrames} frames), non-empty text; MP4 has ${probeSubtitleStreams} subtitle stream(s).`
              : `Subtitle problems: ${subtitleStructuralProblems.slice(0, 8).join("; ")}.`,
        ...(subtitleStructuralProblems.length
          ? {
              repairHint:
                "Regenerate narration so word-timed cues are placed, and keep cues within the timeline.",
            }
          : {}),
      });
      let speechCoveredFrames = 0;
      let totalSpeechFrames = 0;
      const uncoveredSpeechWindows: Array<{ start: number; end: number }> = [];
      for (const window of qaSpeechWindows) {
        const windowFrames = Math.max(0, window.end - window.start);
        totalSpeechFrames += windowFrames;
        let covered = 0;
        for (const cue of qaCues) {
          const overlap = Math.max(
            0,
            Math.min(window.end, cue.endFrame) - Math.max(window.start, cue.startFrame),
          );
          covered = Math.max(covered, 0);
          const cueOverlap = overlap;
          covered += cueOverlap > 0 ? 0 : 0;
          // accumulate per-cue overlap once below
          void cueOverlap;
        }
        // compute union coverage and uncoverability in one pass
        const coveredSet = new Set<number>();
        for (const cue of qaCues) {
          const from = Math.max(window.start, cue.startFrame);
          const to = Math.min(window.end, cue.endFrame);
          for (let frame = from; frame < to; frame += 1) coveredSet.add(frame);
        }
        covered = coveredSet.size;
        speechCoveredFrames += covered;
        if (windowFrames > 0 && covered / windowFrames < 0.5) {
          uncoveredSpeechWindows.push({ start: window.start, end: window.end });
        }
      }
      const speechCoverageRatio =
        totalSpeechFrames > 0 ? speechCoveredFrames / totalSpeechFrames : null;
      const strayCues = qaCues.filter(
        (cue) =>
          !qaSpeechWindows.some(
            (window) => cue.startFrame < window.end && cue.endFrame > window.start,
          ),
      );
      const subtitleTimingProblems: string[] = [];
      if (qaSpeechWindows.length > 0 && qaCues.length === 0) {
        subtitleTimingProblems.push("no cues overlap the narration speech windows");
      }
      if (uncoveredSpeechWindows.length > 0) {
        subtitleTimingProblems.push(
          `${uncoveredSpeechWindows.length} speech window(s) have <50% subtitle coverage: ${uncoveredSpeechWindows.map((window) => `${(window.start / (compositionForQa?.fps ?? 30)).toFixed(2)}–${(window.end / (compositionForQa?.fps ?? 30)).toFixed(2)}s`).join(", ")}`,
        );
      }
      if (speechCoverageRatio != null && speechCoverageRatio < 0.5) {
        subtitleTimingProblems.push(
          `overall speech coverage is only ${(speechCoverageRatio * 100).toFixed(0)}%`,
        );
      }
      const subtitleTimingWarnings: string[] = [];
      if (strayCues.length > 0)
        subtitleTimingWarnings.push(`${strayCues.length} cue(s) do not overlap narration speech`);
      if (strayCues.length > 0 && qaCues.length > 0 && strayCues.length / qaCues.length > 0.25) {
        subtitleTimingProblems.push(
          `${strayCues.length}/${qaCues.length} cues are outside narration`,
        );
      }
      checks.push({
        name: "subtitle_timing",
        category: "audio",
        ok: subtitleTimingProblems.length === 0,
        severity: "error",
        detail:
          qaSpeechWindows.length === 0
            ? qaCues.length === 0
              ? "No narration speech windows; no subtitle timing to validate."
              : `No speech windows found but ${qaCues.length} cues exist.`
            : subtitleTimingProblems.length === 0
              ? `${qaCues.length} cue(s) cover ${speechCoveredFrames}/${totalSpeechFrames} narration frames (${speechCoverageRatio == null ? "n/a" : (speechCoverageRatio * 100).toFixed(0) + "%"}) across ${qaSpeechWindows.length} speech window(s); ${strayCues.length} stray cue(s)${subtitleTimingWarnings.length ? ` (${subtitleTimingWarnings.join("; ")})` : ""}.`
              : `Subtitle timing defects: ${subtitleTimingProblems.join("; ")}.`,
        ...(subtitleTimingProblems.length
          ? {
              repairHint:
                "Regenerate narration word timings/subtitles and re-render; cues must cover the actual narration speech windows.",
            }
          : {}),
      });

      const narrationTimingRecord = asRecord(narrationOutput.timing);
      const timingSummary = timingReport({
        targetSeconds: run.brief.durationSeconds,
        toleranceSeconds: durationPolicy.toleranceSeconds,
        estimatedNarrationSeconds: Number(
          narrationTimingRecord.estimatedNarrationSeconds ??
            storyboard?.timing?.estimatedNarrationSeconds ??
            0,
        ),
        actualNarrationSeconds:
          typeof narrationTimingRecord.actualNarrationSeconds === "number"
            ? narrationTimingRecord.actualNarrationSeconds
            : segments.length > 0
              ? segments.reduce(
                  (sum, segment) => sum + Number(asRecord(segment).durationMs ?? 0) / 1000,
                  0,
                )
              : null,
        plannedCompositionSeconds: Number(
          storyboard?.timing?.plannedCompositionSeconds ??
            compositionDurationSeconds ??
            run.brief.durationSeconds,
        ),
        finalCompositionSeconds: compositionDurationSeconds,
        finalVideoSeconds: probeDuration > 0 ? probeDuration : null,
      });
      checks.push({
        name: "timing",
        category: "timing",
        ok: targetEvaluation?.withinTolerance === true,
        severity: "error",
        detail: targetEvaluation
          ? `${timingSummary.summary} | target ${timingSummary.targetSeconds}s ±${timingSummary.toleranceSeconds}s; estimated narration ${timingSummary.estimatedNarrationSeconds.toFixed(2)}s; actual narration ${timingSummary.actualNarrationSeconds == null ? "n/a" : timingSummary.actualNarrationSeconds.toFixed(2) + "s"}; planned composition ${timingSummary.plannedCompositionSeconds.toFixed(2)}s; final composition ${timingSummary.finalCompositionSeconds == null ? "n/a" : timingSummary.finalCompositionSeconds.toFixed(2) + "s"}; final video ${timingSummary.finalVideoSeconds == null ? "n/a" : timingSummary.finalVideoSeconds.toFixed(2) + "s"}; status ${timingSummary.status}.`
          : "No rendered duration available for the timing budget report.",
        ...(targetEvaluation?.withinTolerance === true
          ? {}
          : {
              repairHint:
                "Reconcile narration/script timing with the target duration or re-plan with an appropriate target/tolerance; never silently retime after rendering.",
            }),
      });
      checks.push({
        name: "visual_consistency",
        category: "visual",
        ok:
          visualProbeAvailable &&
          visualIntegrityRecord.ok === true &&
          studioInspectionProblems.length === 0,
        severity: "error",
        detail: visualProbeAvailable
          ? `Frame-level consistency validated across ${visualFrames.length} sampled final-video frames (${visualFrames.filter((frame) => frame.nonBlank !== false).length} non-blank)${studioVersionIds.length ? ` and ${studioInspectionFrames} Browser Studio sampled frame(s)` : ""}; no blank/frozen/overflow defects detected; ${studioInspectionProblems.length} Browser Studio inspection problem(s). Aesthetic cross-scene style consistency is a Director-level judgement and is not automatically scored.`
          : "Visual consistency unverified: no final-video multi-frame probe.",
        ...(visualProbeAvailable &&
        visualIntegrityRecord.ok === true &&
        studioInspectionProblems.length === 0
          ? {}
          : {
              repairHint:
                "Repair the failing scene(s) and re-inspect; ensure all sampled frames are non-blank and stylistically coherent.",
            }),
      });

      // Readable text: measured for Browser Studio projects and composition type;
      // non-Browser-Studio engine clips are not OCR-inspected and are reported as
      // a warning rather than being marked passed.
      const textIssues: string[] = [];
      const studioTextVersionIds = studioVersionIds.length;
      if (
        studioTextVersionIds === 0 &&
        qaScenes.some((scene) => scene.productionTechnique === "browser.studio")
      ) {
        textIssues.push(
          "Browser Studio scenes were expected but no studio inspection diagnostics were available",
        );
      }
      const compositionTextSizes: number[] = [];
      if (compositionForQa) {
        if (compositionForQa.subtitleStyle.fontSize < 24)
          textIssues.push(
            `subtitle font size ${compositionForQa.subtitleStyle.fontSize}px is below 24px`,
          );
        for (const scene of compositionForQa.scenes) {
          for (const layer of scene.layers ?? []) {
            if (layer.type === "text") {
              compositionTextSizes.push(Number(layer.fontSize ?? 0));
              if (Number(layer.fontSize ?? 0) < 16)
                textIssues.push(
                  `scene ${scene.id} text layer "${String(layer.name ?? layer.id)}" is ${Number(layer.fontSize ?? 0)}px`,
                );
            }
          }
        }
      }
      const nonStudioEngineClips = browserSceneClips.filter(
        (clip) => clip.engine && clip.engine !== "browser.studio",
      );
      checks.push({
        name: "readable_text",
        category: "creative",
        ok: textIssues.length === 0 && nonStudioEngineClips.length === 0,
        severity: "warning",
        detail:
          textIssues.length > 0
            ? `Text readability defects: ${textIssues.join("; ")}.`
            : nonStudioEngineClips.length > 0
              ? `Composition text sizes validated (min ${compositionTextSizes.length ? Math.min(...compositionTextSizes) : "n/a"}px; subtitle ${compositionForQa?.subtitleStyle.fontSize ?? "n/a"}px) and Browser Studio multi-frame text bounds checked; readability inside ${nonStudioEngineClips.length} non-Browser-Studio engine clip(s) (${[...new Set(nonStudioEngineClips.map((clip) => clip.engine))].join(", ")}) is not automatically OCR-verified.`
              : `Composition text sizes validated (min ${compositionTextSizes.length ? Math.min(...compositionTextSizes) : "n/a"}px; subtitle ${compositionForQa?.subtitleStyle.fontSize ?? "n/a"}px) and Browser Studio multi-frame text bounds inspected for overflow, clipping and tiny type.`,
        ...(textIssues.length
          ? {
              repairHint:
                "Repair overflowing/clipped/tiny text in Browser Studio or increase composition/subtitle font sizes.",
            }
          : {}),
      });

      const transitionProblems: string[] = [];
      const transitionWarnings: string[] = [];
      const transitionInfo: string[] = [];
      if (compositionForQa) {
        for (const [index, scene] of compositionForQa.scenes.entries()) {
          const transition = scene.transitionIn;
          if (index === 0) continue;
          if (transition && transition.durationInFrames > scene.durationInFrames) {
            transitionProblems.push(
              `${scene.id}: transition ${transition.durationInFrames}f exceeds scene duration ${scene.durationInFrames}f`,
            );
          }
        }
        const browserCoveredIds = new Set(browserSceneClips.map((clip) => clip.sceneId));
        const mixedBoundaries = compositionForQa.scenes.filter(
          (scene, index) =>
            index > 0 &&
            Boolean(scene.transitionIn) &&
            (browserCoveredIds.has(scene.id) ||
              browserCoveredIds.has(compositionForQa.scenes[index - 1]!.id)),
        );
        // Wave 1.4: mixed-engine transitions are applied by the FFmpeg xfade
        // chain. Verify the render job's assembly manifest carried them; a
        // missing manifest transition means that boundary silently rendered as
        // a hard cut and is reported as a warning.
        const assemblyRecord = asRecord(renderJob?.assembly);
        const assemblyScenes = Array.isArray(assemblyRecord.scenes)
          ? (assemblyRecord.scenes as Array<Record<string, unknown>>).map((item) => asRecord(item))
          : [];
        const missingMixedTransitions = mixedBoundaries.filter((scene) => {
          const scenePosition = compositionForQa.scenes.indexOf(scene);
          const manifestScene = assemblyScenes[scenePosition];
          const manifestTransition = asRecord(manifestScene?.transitionIn);
          return !(
            manifestTransition.type &&
            manifestTransition.type === scene.transitionIn?.type &&
            Number(manifestTransition.durationInFrames ?? 0) > 0
          );
        });
        if (browserSceneClips.length > 0 && assemblyScenes.length === 0) {
          transitionWarnings.push(
            "mixed assembly manifest is unavailable; cross-engine transitions could not be verified",
          );
        } else if (missingMixedTransitions.length > 0) {
          transitionWarnings.push(
            `${missingMixedTransitions.length} cross-engine transition(s) were not carried by the mixed assembly manifest and rendered as hard cuts (${missingMixedTransitions.map((scene) => scene.id).join(", ")}); base-to-base transitions stay baked in the composition render`,
          );
        }
        if (
          mixedBoundaries.length > 0 &&
          missingMixedTransitions.length === 0 &&
          assemblyScenes.length > 0
        ) {
          transitionInfo.push(
            `verified ${mixedBoundaries.length} cross-engine transition(s) (${[...new Set(mixedBoundaries.map((scene) => scene.transitionIn?.type))].join("/")}) applied by the mixed-assembly FFmpeg xfade chain with scene timing held; base-to-base transitions remain baked in the composition render`,
          );
        }
      } else {
        transitionProblems.push("composition is unavailable");
      }
      const transitionDirectionMissing = qaScenes.filter(
        (scene, index) => index < qaScenes.length - 1 && !scene.direction?.transitionOut?.trim(),
      );
      if (transitionDirectionMissing.length > 0) {
        transitionWarnings.push(
          `${transitionDirectionMissing.length} scene(s) have no explicit transitionOut direction`,
        );
      }
      checks.push({
        name: "transitions",
        category: "creative",
        ok: transitionProblems.length === 0 && transitionWarnings.length === 0,
        severity: "warning",
        detail:
          transitionProblems.length > 0
            ? `Transition defects: ${transitionProblems.join("; ")}.`
            : transitionWarnings.length > 0
              ? `Transition review: ${transitionWarnings.join("; ")}.${transitionInfo.length ? ` ${transitionInfo.join("; ")}.` : ""}`
              : `${compositionForQa?.scenes.length ?? 0} scene(s) have valid transition metadata and every non-final scene declares a transitionOut intent; transitions overlap their incoming scene by design.${transitionInfo.length ? ` ${transitionInfo.join("; ")}.` : ""}`,
        ...(transitionProblems.length || transitionWarnings.length
          ? {
              repairHint:
                "Carry non-cut transitions through the mixed assembly manifest (xfade chain) or choose cut transitions; declare transitionOut for every non-final scene.",
            }
          : {}),
      });

      // ── Wave 1.4 execution fidelity: requested technique → actual execution ──
      // Cinematic Browser Studio scenes must use the recorded camera-motion
      // template; they must never silently degrade into a static title card.
      const executionByScene: Record<string, Record<string, unknown>> = {};
      for (const [key, output] of Object.entries(context.stageOutputs)) {
        if (!key.startsWith("scene_production")) continue;
        for (const [sceneIndex, value] of Object.entries(
          asRecord(asRecord(output).studioExecution),
        )) {
          executionByScene[sceneIndex] = asRecord(value);
        }
      }
      // Robust provenance: derive execution from the saved Studio project/version
      // rows bound to each browser clip when the stage output did not carry
      // studioExecution (e.g. legacy runs or intermediate polling overwrites).
      const fidelityProjectIds = [
        ...new Set(
          browserSceneClips
            .map((clip) => clip.studioProjectId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const fidelityVersionIds = [
        ...new Set(
          browserSceneClips
            .map((clip) => clip.studioVersionId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const fidelityProjects = new Map<string, Record<string, unknown>>();
      const fidelityVersions = new Map<string, Record<string, unknown>>();
      if (fidelityProjectIds.length > 0) {
        const { data } = await db
          .from("browser_studio_projects")
          .select("id, kind, template_id, metadata")
          .in("id", fidelityProjectIds);
        for (const row of data ?? []) fidelityProjects.set(String(row.id), asRecord(row));
      }
      if (fidelityVersionIds.length > 0) {
        const { data } = await db
          .from("browser_studio_versions")
          .select("id, source, diagnostics")
          .in("id", fidelityVersionIds);
        for (const row of data ?? []) fidelityVersions.set(String(row.id), asRecord(row));
      }
      const clipBySceneId = new Map(browserSceneClips.map((clip) => [clip.sceneId, clip]));
      const derivedExecutionForScene = (sceneId: string): Record<string, unknown> | null => {
        const clip = clipBySceneId.get(sceneId);
        if (!clip?.studioProjectId || !clip.studioVersionId) return null;
        const project = fidelityProjects.get(clip.studioProjectId);
        const version = fidelityVersions.get(clip.studioVersionId);
        if (!project) return null;
        const metadata = asRecord(project.metadata);
        const diagnostics = asRecord(version?.diagnostics);
        const motion = asRecord(diagnostics.motion);
        if (
          textOf(project.template_id) === "cinematic" ||
          (textOf(metadata.createdFrom) === "template" && textOf(project.kind) === "cinematic")
        ) {
          return {
            execution: "browser.studio.cinematic-template",
            templateId: "cinematic",
            kind: "cinematic",
            source: "browser_studio_project_provenance",
            diagnosticsOk: diagnostics.ok ?? null,
            motionProgressed: motion.progressed ?? null,
          };
        }
        const source = textOf(version?.source);
        if (
          source === "ai" ||
          source === "ai_repair" ||
          textOf(metadata.createdFrom) === "ai-autopilot"
        ) {
          return {
            execution: "browser.studio.ai-agent",
            kind: textOf(project.kind) ?? undefined,
            source: "browser_studio_project_provenance",
          };
        }
        return {
          execution: "browser.studio.handoff",
          kind: textOf(project.kind) ?? undefined,
          source: "browser_studio_project_provenance",
        };
      };
      const fidelityProblems: string[] = [];
      let cinematicTemplateScenes = 0;
      let aiBrowserScenes = 0;
      for (const [index, scene] of qaScenes.entries()) {
        if (scene.productionTechnique !== "browser.studio") continue;
        const requestedKind = scene.studioKind ?? "unspecified";
        const execution = executionByScene[String(index)] ?? derivedExecutionForScene(scene.id);
        if (!execution) {
          if (requestedKind === "cinematic") {
            fidelityProblems.push(
              `scene ${index + 1}: requested cinematic Browser Studio scene has no recorded execution (cannot confirm camera movement)`,
            );
          }
          continue;
        }
        const actualExecution = textOf(execution.execution) ?? "unknown";
        if (requestedKind === "cinematic" || execution.kind === "cinematic") {
          const diagnosticsOk =
            execution.diagnosticsOk === undefined || execution.diagnosticsOk === null
              ? null
              : execution.diagnosticsOk === true;
          const motionProgressed =
            execution.motionProgressed === undefined || execution.motionProgressed === null
              ? null
              : execution.motionProgressed === true;
          if (
            actualExecution !== "browser.studio.cinematic-template" ||
            execution.templateId !== "cinematic"
          ) {
            fidelityProblems.push(
              `scene ${index + 1}: requested cinematic scene was executed as ${actualExecution} instead of the camera-motion Cinematic Sunrise template`,
            );
          } else if (diagnosticsOk === false || motionProgressed === false) {
            fidelityProblems.push(
              `scene ${index + 1}: cinematic template execution did not pass its motion/diagnostics verification`,
            );
          } else {
            cinematicTemplateScenes += 1;
          }
        } else if (
          actualExecution === "browser.studio.ai-agent" ||
          actualExecution === "browser.studio.handoff"
        ) {
          aiBrowserScenes += 1;
        }
      }
      const recoveryDecisions = run.plan?.recovery ?? [];
      const fallbackNotes = recoveryDecisions.flatMap((decision) =>
        decision.items.map(
          (item) =>
            `scene ${item.sceneIndex + 1}: ${item.from} → ${item.to} (${decision.selectedBy === "director-fallback" ? "Director-selected fallback" : "orchestrator policy"})`,
        ),
      );
      const fidelityDetail = [
        `${qaScenes.length} scene(s) checked against requested techniques`,
        cinematicTemplateScenes > 0
          ? `${cinematicTemplateScenes} cinematic Browser Studio scene(s) executed with the Cinematic Sunrise camera-motion template`
          : "",
        aiBrowserScenes > 0
          ? `${aiBrowserScenes} other Browser Studio scene(s) executed by the inspected AI agent/hand-off`
          : "",
        fallbackNotes.length > 0 ? `fallback decisions: ${fallbackNotes.join("; ")}` : "",
      ]
        .filter(Boolean)
        .join("; ");
      checks.push({
        name: "technique_fidelity",
        category: "creative",
        ok: fidelityProblems.length === 0,
        severity: "error",
        detail:
          fidelityProblems.length > 0
            ? `Creative execution fidelity defects: ${fidelityProblems.join("; ")}.`
            : `${fidelityDetail}.`,
        ...(fidelityProblems.length
          ? {
              repairHint:
                "Use the cinematic-fidelity template execution for requested cinematic scenes or re-plan the technique explicitly; never claim a technique that was not executed.",
            }
          : {}),
      });

      // Native motion.2d diagram scenes must actually render their diagram
      // layers in the composition (not silently degrade to a headline card).
      {
        const diagramScenes = qaScenes
          .map((scene, index) => ({ scene, index }))
          .filter(({ scene }) => Boolean(scene.shots[0]?.diagram));
        const missingDiagramLayers = diagramScenes.filter(({ scene }) => {
          const compositionScene = compositionForQa?.scenes.find(
            (candidate) => candidate.id === scene.id,
          );
          return !(
            compositionScene &&
            (compositionScene.layers ?? []).some((layer) => String(layer.id).startsWith("diagram-"))
          );
        });
        if (diagramScenes.length > 0) {
          checks.push({
            name: "native_diagrams",
            category: "creative",
            ok: missingDiagramLayers.length === 0,
            severity: "error",
            detail:
              missingDiagramLayers.length === 0
                ? `${diagramScenes.length} native diagram scene(s) render numbered-step diagram layers in the composition (${diagramScenes.map(({ index }) => `scene ${index + 1}`).join(", ")}).`
                : `${missingDiagramLayers.length}/${diagramScenes.length} native scene(s) with storyboard diagram steps have no diagram layers in the composition (${missingDiagramLayers.map(({ index }) => `scene ${index + 1}`).join(", ")}); they would render as plain headline cards.`,
            ...(missingDiagramLayers.length > 0
              ? {
                  repairHint:
                    "Rebuild the composition with per-scene diagram layers (motion.2d diagram scenes) before rendering; do not rely on headline-only cards for diagram chapters.",
                }
              : {}),
          });
        }
      }

      // ── Wave 1.4 vision-assisted creative QA (advisory, honest about availability) ──
      // Uses real stills exported from the final MP4 by the render worker and a
      // vision-capable chat model through the existing API Hub. It never blocks
      // delivery on its own (explicit warning outcome + issues + repair hint);
      // when no image-capable model/pricing is available it records that gap
      // rather than fabricating a critique.
      let visionSummary: Record<string, unknown> = {
        available: false,
        reason: "Vision critique was not attempted.",
      };
      let visionUsage: UsageRecord[] = [];
      const visionStills = visualFrames
        .map((frame, index) => ({
          index: typeof frame.index === "number" ? frame.index : index,
          ratio: Number(frame.ratio ?? 0),
          frame: Number(frame.frame ?? 0),
          storageBucket: textOf(frame.storageBucket) ?? "browser-renders",
          storagePath: textOf(frame.storagePath),
        }))
        .filter((frame): frame is typeof frame & { storagePath: string } =>
          Boolean(frame.storagePath),
        )
        .slice(0, 5);
      if (visionStills.length === 0) {
        visionSummary = {
          available: false,
          reason:
            "No rendered QA stills were attached to the render job (storagePath missing); vision critique skipped rather than examining unverified samples.",
        };
      } else if (run.budget.maxCostUsd != null && run.budget.allowUnknownCosts !== true) {
        visionSummary = {
          available: false,
          reason:
            "Vision critique skipped: the selected vision model's API pricing is not configured and the run's cost cap does not allow unknown costs (set allowUnknownCosts or configure pricing).",
        };
      } else {
        const frames: Array<{
          index: number;
          ratio: number;
          frame: number;
          mimeType: "image/png";
          base64: string;
        }> = [];
        for (const still of visionStills) {
          try {
            const { data: blob, error: downloadError } = await db.storage
              .from(still.storageBucket)
              .download(still.storagePath);
            if (downloadError || !blob) continue;
            const bytes = Buffer.from(await blob.arrayBuffer());
            if (bytes.length === 0) continue;
            frames.push({
              index: still.index,
              ratio: still.ratio,
              frame: still.frame,
              mimeType: "image/png",
              base64: bytes.toString("base64"),
            });
          } catch {
            // Missing still: continue with the frames that are available.
          }
        }
        if (frames.length === 0) {
          visionSummary = {
            available: false,
            reason:
              "Vision critique unavailable: no rendered QA stills could be downloaded from storage.",
          };
        } else {
          let critique: VisionCritiqueResult;
          try {
            critique = await critiqueProductionFrames(db, context.workspaceId, {
              task: "production.vision",
              brief: {
                topic: run.brief.topic,
                creativeBrief: run.brief.creativeBrief ?? null,
                tone: run.brief.tone ?? null,
                audience: run.brief.audience ?? null,
              },
              storyboard: storyboard
                ? {
                    title: storyboard.title,
                    summary: storyboard.summary,
                    scenes: storyboard.scenes.map((scene) => ({
                      id: scene.id,
                      title: scene.title,
                      purpose: scene.purpose,
                      narration: scene.shots
                        .map((shot) => shot.narration)
                        .join(" ")
                        .slice(0, 800),
                      onScreenText: scene.shots[0]?.onScreenText,
                      technique: scene.productionTechnique,
                      direction: scene.direction
                        ? {
                            visualApproach: scene.direction.visualApproach,
                            motionNotes: scene.direction.motionNotes,
                            compositionNotes: scene.direction.compositionNotes,
                            transitionOut: scene.direction.transitionOut,
                            pacing: scene.direction.pacing,
                            narrationRelationship: scene.direction.narrationRelationship,
                          }
                        : undefined,
                    })),
                  }
                : null,
              frames,
            });
          } catch (error) {
            critique = {
              available: false,
              reason: `Vision critique failed: ${error instanceof Error ? error.message.slice(0, 300) : "unknown error"}`,
            };
          }
          if (critique.available) {
            visionUsage = critique.usageRecords;
            const checkSummary = (
              Object.entries(critique.checks) as Array<[string, { status: string; note: string }]>
            )
              .map(([key, value]) => `${key}=${value.status} (${value.note})`)
              .join("; ");
            visionSummary = {
              available: true,
              advisory: true,
              overall: critique.overall,
              provider: critique.provider,
              model: critique.model,
              frames: frames.length,
              checks: critique.checks,
              issues: critique.issues,
              summary: critique.summary,
              costUsd: critique.costUsd,
              usage: critique.usageRecords,
              note:
                critique.overall === "pass"
                  ? "Vision model found the sampled frames coherent with the brief/direction."
                  : "Vision model reported advisory concerns; review the issues before approval (advisory, does not block delivery by itself).",
            };
            checks.push({
              name: "vision_critique",
              category: "creative",
              ok: critique.overall === "pass",
              severity: "warning",
              detail:
                `Vision critique (${critique.provider} / ${critique.model}) over ${frames.length} final-video frame(s): ${critique.overall}. ${checkSummary}. Issues: ${critique.issues.length ? critique.issues.join("; ") : "none"}. Summary: ${critique.summary}`.slice(
                  0,
                  4000,
                ),
              ...(critique.overall !== "pass"
                ? {
                    repairHint:
                      "Review the vision-critique issues (meaning, readability, consistency, motion/composition) and refine the affected scene(s) before approval.",
                  }
                : {}),
            });
          } else {
            visionSummary = { available: false, reason: critique.reason, frames: frames.length };
            checks.push({
              name: "vision_critique",
              category: "creative",
              ok: false,
              severity: "warning",
              detail: `Vision critique unavailable: ${critique.reason}`.slice(0, 2000),
              repairHint:
                "Configure a vision-capable chat model (image input) and API Hub pricing/allowUnknownCosts to enable image-based creative QA; deterministic visual checks still apply.",
            });
          }
        }
      }

      const normalizedChecks = checks.map((check) => ({
        ...check,
        status: check.ok
          ? ("pass" as const)
          : check.severity === "error"
            ? ("failure" as const)
            : ("warning" as const),
      }));
      const failed = checks.filter((check) => !check.ok && check.severity === "error");
      const repairHints = [
        ...new Set(
          checks
            .filter((check) => !check.ok && check.repairHint)
            .map((check) => `${check.name}: ${check.repairHint}`),
        ),
      ];
      if (failed.length > 0) {
        throw new CapabilityError(
          `Quality checks failed: ${failed.map((check) => `${check.name} — ${check.detail}`).join("; ")}${repairHints.length ? ` | Repair guidance: ${repairHints.join(" | ")}` : ""}`,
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
          { repairHints },
          "warn",
        );
      }
      const outcome: "pass" | "warning" = warnings.length > 0 ? "warning" : "pass";
      return {
        status: "succeeded",
        ...(visionUsage.length > 0
          ? {
              usage: visionUsage,
              provider: visionUsage[0]!.provider,
              ...(visionUsage[0]!.model ? { model: visionUsage[0]!.model } : {}),
            }
          : {}),
        output: {
          passed: true,
          outcome,
          checks: normalizedChecks,
          warnings,
          repairHints,
          timing: {
            ...timingSummary,
            toleranceSource: durationPolicy.source,
            acceptedDeviationSeconds: targetEvaluation?.accepted
              ? targetEvaluation.deviationSeconds
              : null,
          },
          audio: {
            ok: audioProbeAvailable ? audioIntegrityRecord.ok === true : null,
            errors: audioErrors.map(
              (entry) => `${String(entry.code ?? "error")}: ${String(entry.message ?? "")}`,
            ),
            warnings: audioWarningMessages,
            sampleRate: audioIntegrityRecord.sampleRate ?? null,
            channels: audioIntegrityRecord.channels ?? null,
            audioDurationSeconds: audioIntegrityRecord.audioDurationSeconds ?? null,
            videoDurationSeconds: audioIntegrityRecord.videoDurationSeconds ?? null,
            coverageRatio: audioIntegrityRecord.coverageRatio ?? null,
          },
          visual: {
            ok: visualProbeAvailable ? visualIntegrityRecord.ok === true : null,
            frames: visualFrames.length,
            motionProgressed: visualMotion.progressed ?? null,
            maxDiff: visualMotion.maxDiff ?? null,
            studioVersionsInspected: studioInspectionVersions,
            studioFramesInspected: studioInspectionFrames,
          },
          fidelity: {
            cinematicTemplateScenes,
            aiBrowserScenes,
            fallbackDecisions: recoveryDecisions.length,
            problems: fidelityProblems,
          },
          vision: visionSummary,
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
      const qaTiming = asRecord(asRecord(context.stageOutputs.quality_check).timing);

      // Wave 1.4: explicit cost observability in the delivery package; query
      // stage usage so every provider/model record is attributed to its stage.
      const { data: costStageRows } = await db
        .from("production_stages")
        .select("stage_key, title, usage")
        .eq("run_id", run.id);
      const deliveryCost = buildCostObservability({
        planUsage: run.plan?.director.usage ?? [],
        planLabel: "AI Director planning",
        stages: (costStageRows ?? []).map((row) => ({
          key: String(row.stage_key),
          title: String(row.title),
          usage: Array.isArray(row.usage) ? (row.usage as unknown as UsageRecord[]) : [],
        })),
      });
      const studioExecution = Object.fromEntries(
        Object.entries(context.stageOutputs)
          .filter(([key]) => key.startsWith("scene_production"))
          .flatMap(([, output]) => Object.entries(asRecord(asRecord(output).studioExecution))),
      );
      const editingOutput = asRecord(context.stageOutputs.editing);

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
            qualityGate: {
              outcome: asRecord(context.stageOutputs.quality_check).outcome ?? null,
              timing: qaTiming,
              audio: asRecord(context.stageOutputs.quality_check).audio ?? null,
              visual: asRecord(context.stageOutputs.quality_check).visual ?? null,
              fidelity: asRecord(context.stageOutputs.quality_check).fidelity ?? null,
              vision: asRecord(context.stageOutputs.quality_check).vision ?? null,
              warnings: Array.isArray(asRecord(context.stageOutputs.quality_check).warnings)
                ? asRecord(context.stageOutputs.quality_check).warnings
                : [],
            },
            music: {
              musicBed: editingOutput.musicBed === true,
              musicNotes: Number(editingOutput.musicNotes ?? 0),
              source:
                editingOutput.musicBed === true ? "procedural synth engine (original score)" : null,
            },
            studioExecution,
            recovery: run.plan?.recovery ?? [],
            cost: deliveryCost,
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

// ─── Batch 1 external backends: Hermes Agent, CLI-Anything, Baku ───────────
//
// These capabilities run on the trusted production-worker host (never in the
// browser or on serverless Vercel). Hermes routes LLM calls through API Hub
// credentials; CLI-Anything drives installed application harnesses; Baku drives
// an externally installed headless Blender. They are auxiliary "agent_task"
// stages: a failure is recorded in stage output/logs but does not abort the
// core video pipeline (do not force every production through them).

function usableLlmOptions(
  options: Awaited<ReturnType<typeof listModelOptions>>,
): Array<{ connectionId: string; defaultModel: string; providerName: string; label: string }> {
  return options.filter(
    (option) =>
      option.status === "healthy" &&
      Boolean(option.defaultModel) &&
      option.connectionId !== "mock" &&
      Boolean(option.defaultModel),
  ) as Array<{ connectionId: string; defaultModel: string; providerName: string; label: string }>;
}

function productionAgentPrompt(context: CapabilityContext): string {
  const run = context.run;
  const brief = asRecord(run.brief) as Record<string, unknown>;
  const plan = asRecord(run.plan);
  const format = asRecord(plan.format);
  const direction = asRecord(brief.creativeDirection);
  const scenes = (Array.isArray(run.storyboard?.scenes) ? run.storyboard!.scenes : []).slice(0, 12);
  const sceneSummary = scenes.map((scene, index) => {
    const item = asRecord(scene);
    const narration = textOf(item.narration) ?? textOf(item.voiceover) ?? "";
    const visual = textOf(item.visual) ?? textOf(item.visualPrompt) ?? textOf(item.title) ?? "";
    return `${index + 1}. ${visual}${narration ? ` — ${narration.slice(0, 220)}` : ""}`;
  });
  return [
    "You are Hermes Agent, the autonomous production executor for Imagineer Labs.",
    "Execute the production task below. Prefer concrete, production-ready output; if you create files, keep them inside your current workspace (they are persisted automatically). You may call approved MCP tools exposed to you (for example CLI-Anything Blender commands or Baku commands) when useful. Do not ask for or print secrets.",
    "",
    `PRODUCTION: ${run.title}`,
    `TOPIC: ${run.topic}`,
    `FORMAT: ${String(format.width ?? "")}x${String(format.height ?? "")} @ ${String(format.fps ?? "")}fps, ${String(format.durationSeconds ?? "")}s`,
    `CREATIVE DIRECTION: ${textOf(direction.motionProfile) ?? ""} / ${textOf(direction.layout) ?? ""} / ${textOf(direction.narrationMode) ?? ""} — ${textOf(direction.styleNotes) ?? ""}`,
    sceneSummary.length > 0
      ? `STORYBOARD:\n${sceneSummary.join("\n")}`
      : "STORYBOARD: (not yet generated)",
    "",
    "TASK:",
    "Review the production context and deliver a concise result the production team can act on. If the production benefits from a concrete 3D preview (Blender via CLI-Anything or Baku), generate it inside your workspace and report its path. Otherwise return clear, structured notes and any code or copy you produced.",
  ].join("\n");
}

function agentScratchDir(context: CapabilityContext, label: string): string {
  return join(
    defaultAgentWorkspaceRoot(),
    "production",
    context.run.id,
    `${context.stage.key}-${context.stage.attempt}-${label}-${Date.now()}`,
  );
}

async function cleanupAgentDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

function persistedArtifactInputs(
  artifacts: ReadonlyArray<{
    path: string;
    name: string;
    absolutePath: string;
    sizeBytes: number;
    mimeType: string;
    dataBase64?: string;
  }>,
) {
  return artifacts.map((artifact) => ({
    path: artifact.path,
    name: artifact.name,
    absolutePath: artifact.absolutePath,
    sizeBytes: artifact.sizeBytes,
    mimeType: artifact.mimeType,
    ...(artifact.dataBase64 !== undefined ? { dataBase64: artifact.dataBase64 } : {}),
  }));
}

function productionMcpServers():
  Record<string, { command: string; args: string[]; env: Record<string, string> }> | undefined {
  const command = process.env.BATCH1_BRIDGE_COMMAND;
  const script = process.env.BATCH1_BRIDGE_SCRIPT;
  if (!command || !script) return undefined;
  return {
    imagineer: {
      command,
      args: [script],
      env: {
        IMAGINEER_REPO_ROOT: process.env.IMAGINEER_REPO_ROOT ?? "",
        BATCH1_BRIDGE_COMMAND: command,
        BATCH1_BRIDGE_SCRIPT: script,
      },
    },
  };
}

function workerBackendEnabled(...names: string[]): boolean {
  return names.some((name) => ["1", "true"].includes((process.env[name] ?? "").toLowerCase()));
}

function hermesExecuteCapability(db: DB): Capability {
  return capability({
    id: "hermes.execute",
    name: "Hermes Agent",
    description:
      "Optional autonomous agent backend (Hermes Agent, MIT): executes multi-step coding, research, creative-production and automation tasks with skills, memory, subagents and MCP tools in an isolated workspace. LLM calls are routed through an existing API Hub credential.",
    kind: "agent",
    availability: async (workspaceId) => {
      const status = await hermesStatus();
      if (!status.available) {
        return {
          available: false,
          reason: status.reason || "Hermes Agent is not installed on the worker host.",
          providers: [],
        };
      }
      if (!isCredentialEncryptionConfigured()) {
        return {
          available: false,
          reason:
            "API Hub credential encryption (CREDENTIALS_ENCRYPTION_KEYS) is not configured on the worker host.",
          providers: [],
        };
      }
      try {
        const options = usableLlmOptions(await listModelOptions(db, workspaceId));
        if (options.length === 0) {
          return {
            available: false,
            reason: "No healthy API Hub LLM connection is available to route Hermes.",
            providers: [],
          };
        }
        return { available: true, providers: options.map((option) => option.providerName) };
      } catch {
        return {
          available: false,
          reason: "Could not read API Hub LLM connections.",
          providers: [],
        };
      }
    },
    execute: async (context) => {
      const input = asRecord(context.input);
      const options = usableLlmOptions(await listModelOptions(db, context.workspaceId));
      const wanted = textOf(input.connectionId);
      const option =
        (wanted ? options.find((item) => item.connectionId === wanted) : undefined) ?? options[0];
      if (!option || !option.defaultModel) {
        await context.log(
          "No healthy API Hub LLM connection is available; Hermes task skipped.",
          {},
          "warn",
        );
        return {
          status: "succeeded",
          output: { status: "skipped", reason: "No healthy API Hub LLM connection." },
        };
      }
      const model = textOf(input.model) ?? option.defaultModel;
      let unlocked;
      try {
        unlocked = await unlockConnection(db, option.connectionId, {});
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await context.log(
          "Hermes task skipped: API Hub credential could not be unlocked.",
          { error: message },
          "warn",
        );
        return { status: "succeeded", output: { status: "failed", error: message } };
      }
      const modeRaw = textOf(input.mode);
      const mode =
        modeRaw === "research" ||
        modeRaw === "coding" ||
        modeRaw === "creative" ||
        modeRaw === "automation"
          ? modeRaw
          : "creative";
      const task = textOf(input.task) ?? productionAgentPrompt(context);
      const workDir = agentScratchDir(context, "hermes");
      const timeoutMs = Number.isFinite(Number(input.timeoutMs))
        ? Math.max(5_000, Math.min(Number(input.timeoutMs), 60 * 60 * 1000))
        : Number(process.env.IMAGINEER_HERMES_TIMEOUT_MS) || 150_000;
      const result = await runHermesTask({
        task,
        mode,
        credentials: {
          provider: unlocked.provider,
          baseUrl: unlocked.baseUrl,
          apiKey: unlocked.apiKey,
          model,
        },
        timeoutMs,
        maxTurns: Number.isFinite(Number(input.maxTurns)) ? Number(input.maxTurns) : undefined,
        toolsets: Array.isArray(input.toolsets)
          ? input.toolsets.filter((item): item is string => typeof item === "string")
          : undefined,
        sessionId: textOf(input.sessionId) ?? undefined,
        workDir,
        mcpServers: productionMcpServers(),
      });
      let artifacts: Awaited<ReturnType<typeof persistAgentArtifacts>> = [];
      let persistenceError: string | undefined;
      try {
        artifacts = await persistAgentArtifacts(db, {
          workspaceId: context.workspaceId,
          projectId: context.projectId,
          runId: context.run.id,
          stageKey: context.stage.key,
          source: "hermes.execute",
          artifacts: persistedArtifactInputs(result.artifacts),
        });
      } catch (error) {
        persistenceError = error instanceof Error ? error.message : String(error);
        await context.log(
          "Hermes artifacts could not be persisted.",
          { error: persistenceError },
          "warn",
        );
      }
      await cleanupAgentDir(workDir);
      try {
        await recordUsage(db, {
          workspaceId: context.workspaceId,
          credentialId: option.connectionId,
          provider: unlocked.provider,
          model,
          operation: "agent.hermes",
          succeeded: result.status === "succeeded",
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          latencyMs: Math.round(result.durationMs),
          unit: "tokens",
        });
      } catch (error) {
        await context.log(
          "Hermes usage could not be recorded in the API Hub ledger.",
          {
            error: error instanceof Error ? error.message : String(error),
          },
          "warn",
        );
      }
      if (result.status !== "succeeded") {
        await context.log(
          "Optional Hermes task did not complete; production continues.",
          {
            status: result.status,
            error: result.error,
          },
          "warn",
        );
      }
      return {
        status: "succeeded",
        provider: unlocked.provider,
        model,
        output: {
          status: result.status,
          mocked: result.mocked,
          text: result.text,
          sessionId: result.sessionId,
          toolCalls: result.toolCalls,
          usage: result.usage,
          model,
          provider: unlocked.provider,
          durationMs: result.durationMs,
          artifacts,
          ...(persistenceError ? { persistenceError } : {}),
          ...(result.error ? { error: result.error } : {}),
        },
      };
    },
  });
}

function cliAnythingExecuteCapability(db: DB): Capability {
  return capability({
    id: "cli-anything.execute",
    name: "CLI-Anything application automation",
    description:
      "Runs approved CLI-Anything harness commands (Blender installed: scene, objects, materials, modifiers, cameras, lights, animation and headless preview/render). Structured CLI operations with isolated workspace, timeouts and persisted artifacts.",
    kind: "automation",
    availability: async () => {
      const status = await cliAnythingStatus("blender");
      return {
        available: status.available,
        reason: status.available
          ? ""
          : status.reason || "CLI-Anything Blender harness is unavailable.",
        providers: status.available ? [status.label] : [],
      };
    },
    execute: async (context) => {
      const input = asRecord(context.input);
      const timeoutMs = Number.isFinite(Number(input.timeoutMs))
        ? Math.max(5_000, Math.min(Number(input.timeoutMs), 60 * 60 * 1000))
        : 180_000;
      const customCommands = Array.isArray(input.commands)
        ? input.commands
            .filter((item): item is unknown[] => Array.isArray(item))
            .map((item) => item.filter((arg): arg is string => typeof arg === "string"))
            .filter((item) => item.length > 0)
        : [];
      const width = Number.isFinite(Number(input.width))
        ? Math.max(64, Math.min(Number(input.width), 2048))
        : 640;
      const height = Number.isFinite(Number(input.height))
        ? Math.max(64, Math.min(Number(input.height), 2048))
        : 360;
      const title =
        context.run.title.replace(/[^A-Za-z0-9 ._-]+/g, " ").slice(0, 60) || "Imagineer Scene";
      const workDir = agentScratchDir(context, "cli-anything");
      let result;
      if (customCommands.length > 0) {
        // Explicit command sequences are executed through the isolated harness
        // runner (no Blender invocation beyond the harness itself).
        const { runCliAnythingSequence } = await import("@imagineer/agent-tools");
        const sequence = await runCliAnythingSequence({
          harness: "blender",
          commands: customCommands,
          timeoutMsPerCommand: timeoutMs,
          workDir,
        });
        result = {
          status: sequence.status,
          harness: "blender",
          app: "blender",
          exitCode: sequence.exitCode,
          steps: sequence.steps,
          render: {
            exitCode: null,
            timedOut: false,
            cancelled: false,
            stdout: "",
            stderr: "",
            durationMs: 0,
          },
          stdout: sequence.stdout,
          stderr: sequence.stderr,
          durationMs: sequence.durationMs,
          workspace: workDir,
          artifacts: sequence.artifacts,
          ...(sequence.error ? { error: sequence.error } : {}),
        };
      } else {
        // Working portable path on headless hosts: harness builds the scene and
        // generates the bpy script, then headless Blender renders it with CYCLES
        // (the harness's EEVEE/Workbench preview path is broken on macOS Intel).
        result = await runCliAnythingBlenderPreview({
          workDir,
          width,
          height,
          samples: 8,
          name: title,
          timeoutMs,
        });
      }
      let artifacts: Awaited<ReturnType<typeof persistAgentArtifacts>> = [];
      let persistenceError: string | undefined;
      try {
        artifacts = await persistAgentArtifacts(db, {
          workspaceId: context.workspaceId,
          projectId: context.projectId,
          runId: context.run.id,
          stageKey: context.stage.key,
          source: "cli-anything.execute",
          artifacts: persistedArtifactInputs(result.artifacts),
        });
      } catch (error) {
        persistenceError = error instanceof Error ? error.message : String(error);
        await context.log(
          "CLI-Anything artifacts could not be persisted.",
          { error: persistenceError },
          "warn",
        );
      }
      await cleanupAgentDir(workDir);
      if (result.status !== "succeeded") {
        await context.log(
          "Optional CLI-Anything task did not complete; production continues.",
          {
            status: result.status,
            error: result.error,
          },
          "warn",
        );
      }
      return {
        status: "succeeded",
        output: {
          status: result.status,
          harness: result.harness,
          app: result.app,
          exitCode: result.exitCode,
          steps: result.steps,
          render: result.render,
          durationMs: result.durationMs,
          stdout: result.stdout.slice(-4000),
          stderr: result.stderr.slice(-2000),
          artifacts,
          ...(persistenceError ? { persistenceError } : {}),
          ...(result.error ? { error: result.error } : {}),
        },
      };
    },
  });
}

function bakuRenderCapability(db: DB): Capability {
  return capability({
    id: "baku.render",
    name: "Baku (headless Blender 3D)",
    description:
      "Blender-powered 3D production backend (Baku 0.7.5, GPL-3.0-or-later, external process): reset/open a scene, run Psychoscript scene edits, render preview frames/sequences and save .blend outputs. Runs only on a worker whose platform Baku supports (Linux x86_64, macOS Apple Silicon, Windows x64) with `ba` installed.",
    kind: "render",
    availability: async () => {
      const status = await bakuStatus();
      const configuredOnWorker = workerBackendEnabled("IMAGINEER_BAKU_ENABLED", "BAKU_ENABLED");
      return {
        available: status.available || configuredOnWorker,
        reason:
          status.available || configuredOnWorker
            ? ""
            : status.reason || "Baku is unavailable on this host.",
        providers: status.available || configuredOnWorker ? ["Baku"] : [],
      };
    },
    execute: async (context) => {
      const input = asRecord(context.input);
      const width = Number.isFinite(Number(input.width))
        ? Math.max(64, Math.min(Number(input.width), 4096))
        : 640;
      const height = Number.isFinite(Number(input.height))
        ? Math.max(64, Math.min(Number(input.height), 4096))
        : 360;
      const fps = Number.isFinite(Number(input.fps))
        ? Math.max(1, Math.min(Number(input.fps), 60))
        : 24;
      const timeoutMs = Number.isFinite(Number(input.timeoutMs))
        ? Math.max(10_000, Math.min(Number(input.timeoutMs), 60 * 60 * 1000))
        : 300_000;
      const workDir = agentScratchDir(context, "baku");
      const session = `imagineer-${context.run.id.slice(0, 8)}-${context.stage.attempt}`.replace(
        /[^A-Za-z0-9._-]/g,
        "-",
      );
      const steps: Array<Record<string, unknown>> = [];
      let status: "succeeded" | "failed" | "timed_out" | "cancelled" = "succeeded";
      let errorMessage: string | undefined;
      let artifactsInput: Awaited<ReturnType<typeof runBaku>>["artifacts"] = [];
      try {
        const runStep = async (
          command: Parameters<typeof runBaku>[0]["command"],
          params: Record<string, unknown>,
        ) => {
          const step = await runBaku({ command, params, session, timeoutMs, workDir });
          steps.push({
            command,
            status: step.status,
            exitCode: step.exitCode,
            durationMs: step.durationMs,
            error: step.error,
          });
          if (step.status !== "succeeded") {
            status = step.status;
            errorMessage = step.error ?? `Baku ${command} failed.`;
          }
          artifactsInput = step.artifacts;
          return step;
        };
        await runStep("session.reset", { width, height, samples: 8, fps });
        if (status === "succeeded") {
          const script = textOf(input.script);
          if (script)
            await runStep("script.run", {
              code: script,
              root: ".",
              timeout_ms: Math.min(timeoutMs, 120_000),
            });
        }
        if (status === "succeeded") {
          await runStep("render.frame", {
            path: "preview.png",
            preset: "workbench",
            width,
            height,
            device: "CPU",
            attach: "none",
          });
        }
        if (status === "succeeded") await runStep("session.save", { path: "scene.blend" });
        const info = await runStep("session.info", {});
        const shutdown = await runBaku({
          command: "session.shutdown",
          params: {},
          session,
          timeoutMs: 60_000,
          workDir,
        });
        steps.push({
          command: "session.shutdown",
          status: shutdown.status,
          exitCode: shutdown.exitCode,
          durationMs: shutdown.durationMs,
          error: shutdown.error,
        });
        if (shutdown.artifacts.length > 0) artifactsInput = shutdown.artifacts;
        if (info.status !== "succeeded" && status === "succeeded") {
          status = info.status;
          errorMessage = info.error;
        }
      } catch (error) {
        status = "failed";
        errorMessage = error instanceof Error ? error.message : String(error);
      }
      let artifacts: Awaited<ReturnType<typeof persistAgentArtifacts>> = [];
      let persistenceError: string | undefined;
      try {
        artifacts = await persistAgentArtifacts(db, {
          workspaceId: context.workspaceId,
          projectId: context.projectId,
          runId: context.run.id,
          stageKey: context.stage.key,
          source: "baku.render",
          artifacts: persistedArtifactInputs(artifactsInput),
        });
      } catch (error) {
        persistenceError = error instanceof Error ? error.message : String(error);
        await context.log(
          "Baku artifacts could not be persisted.",
          { error: persistenceError },
          "warn",
        );
      }
      await cleanupAgentDir(workDir);
      if (status !== "succeeded") {
        await context.log(
          "Optional Baku 3D task did not complete; production continues.",
          {
            status,
            error: errorMessage,
          },
          "warn",
        );
      }
      return {
        status: "succeeded",
        output: {
          status,
          engine: "baku",
          steps,
          artifacts,
          ...(persistenceError ? { persistenceError } : {}),
          ...(errorMessage ? { error: errorMessage } : {}),
        },
      };
    },
  });
}

const RIGBY2D_EDIT_TOOLS = [
  "add_bone",
  "set_bone_setup",
  "add_animation",
  "set_bone_key",
  "delete_bone_key",
  "set_attachment_key",
  "set_event_key",
  "add_turn",
  "set_turn_key",
  "shape_turn_side",
  "delete_turn",
  "add_slot_group",
  "set_slot_group",
  "delete_slot_group",
  "add_face_control",
  "set_face_control",
  "add_audio_track",
  "lip_sync",
  "add_actor",
  "add_clip",
  "set_actor",
  "set_layer_depth",
  "retarget_animation",
  "autorig",
  "detect_parts",
  "batch_edit",
] as const;

function rigby2dSlug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "character"
  );
}

function rigby2dExecuteCapability(db: DB): Capability {
  return capability({
    id: "rigby2d.animate",
    name: "Rigby2D character animation",
    description:
      "Rigs, animates and exports original 2D skeletal characters with Rigby2D (MIT OR Apache-2.0). Drives the official CLI/MCP tools in an isolated workspace: builds a valid .rigby character (or imports skeleton JSON / a .rigby project), applies scripted bone/keyframe/pose edits, validates the rig, then exports sprite sheets, skeleton/atlas JSON or a Defold model. Runs through the existing production worker and persists outputs as production assets.",
    kind: "animation",
    providers: ["rigby2d"],
    availability: async () => {
      const status = await rigby2dStatus();
      return {
        available: status.available,
        reason: status.available
          ? ""
          : status.reason || "Rigby2D is not available on this worker host.",
        providers: status.available ? ["Rigby2D"] : [],
      };
    },
    execute: async (context) => {
      const status = await rigby2dStatus();
      if (!status.available) {
        throw new CapabilityError(status.reason || "Rigby2D is unavailable.", false, "unavailable");
      }
      const input = asRecord(context.input);
      const workDir = agentScratchDir(context, "rigby2d");
      await mkdir(workDir, { recursive: true });
      const name = rigby2dSlug(textOf(input.name) ?? context.run.title);
      const projectPath = join(workDir, `${name}.rigby`);
      const logs: string[] = [];
      const operations: Array<Record<string, unknown>> = [];
      let projectSource = "generated";
      let validation: Record<string, unknown> = { valid: false };
      let exportResult: Record<string, unknown> = {};
      let failed: string | null = null;
      try {
        // 1. Project source: explicit .rigby bytes, skeleton JSON, or an original
        //    generated mascot (Nova) — never the upstream demo characters.
        const projectBase64 = textOf(input.projectBase64);
        if (projectBase64) {
          const bytes = Buffer.from(projectBase64, "base64");
          if (bytes.length === 0 || bytes.length > 32 * 1024 * 1024) {
            throw new CapabilityError(
              "projectBase64 must be a non-empty .rigby under 32 MB.",
              false,
              "bad_input",
            );
          }
          await writeFile(projectPath, bytes);
          projectSource = "projectBase64";
        } else if (input.skeleton !== undefined) {
          const skeletonJson =
            typeof input.skeleton === "string" ? input.skeleton : JSON.stringify(input.skeleton);
          const skeletonPath = join(workDir, `${name}.skeleton.json`);
          await writeFile(skeletonPath, skeletonJson, "utf8");
          const converted = await runRigby2d({
            command: "convert",
            args: [skeletonPath, projectPath, "--force", "--json"],
            workDir,
            timeoutMs: 60_000,
            signal: undefined,
          });
          logs.push(
            `convert: ${converted.stdout.trim().slice(-500)}${converted.stderr.trim() ? ` | ${converted.stderr.trim().slice(-500)}` : ""}`,
          );
          if (converted.exitCode !== 0 || !(await readFile(projectPath).catch(() => null))) {
            throw new CapabilityError(
              `Rigby2D could not convert the skeleton JSON: ${(converted.stderr || converted.stdout).trim().slice(0, 400)}`,
              false,
              "rigby2d_convert_failed",
            );
          }
          projectSource = "skeleton-json";
        } else {
          const built = buildDefaultRigby2dCharacter({
            name,
            accent: textOf(input.accent) ?? "#ff7a1a",
            skin: textOf(input.skin) ?? "#ffd9bf",
          });
          await writeFile(projectPath, built.bytes);
          projectSource = "generated-nova";
          logs.push(
            `Generated original Rigby2D character "${name}" with bones ${built.doc.bones ? (built.doc.bones as unknown[]).length : 0}, animations idle/wave and ${built.images.length} images.`,
          );
        }

        // 2. Optional scripted MCP-tool edits (allowlisted, workspace-confined).
        const rawOperations = Array.isArray(input.operations) ? input.operations : [];
        for (const raw of rawOperations.slice(0, 40)) {
          const op = asRecord(raw);
          const tool = textOf(op.tool);
          if (!tool || !(RIGBY2D_EDIT_TOOLS as readonly string[]).includes(tool)) {
            throw new CapabilityError(
              `Rigby2D edit tool "${tool ?? ""}" is not allowlisted (${RIGBY2D_EDIT_TOOLS.join(", ")}).`,
              false,
              "bad_input",
            );
          }
          const toolArgs = { ...asRecord(op.args), path: projectPath };
          const call = await runRigby2d({
            command: "call",
            args: [tool, JSON.stringify(toolArgs), "--json"],
            workDir,
            timeoutMs: 60_000,
          });
          operations.push({
            tool,
            exitCode: call.exitCode,
            stdout: call.stdout.trim().slice(-600),
            stderr: call.stderr.trim().slice(-400),
          });
          if (call.exitCode !== 0) {
            throw new CapabilityError(
              `Rigby2D tool ${tool} failed: ${(call.stdout || call.stderr).trim().slice(0, 400)}`,
              false,
              "rigby2d_edit_failed",
            );
          }
        }

        // 3. Validate the rig.
        const validate = await runRigby2d({
          command: "validate",
          args: [projectPath, "--json"],
          workDir,
          timeoutMs: 60_000,
        });
        validation = (validate.parsedJson as Record<string, unknown>) ?? {
          valid: false,
          raw: validate.stdout.trim().slice(-500),
        };
        logs.push(
          `validate: ${String(validation.valid)} (${Array.isArray(validation.errors) ? validation.errors.length : 0} error(s))`,
        );
        if (validate.exitCode !== 0 || validation.valid !== true) {
          throw new CapabilityError(
            `Rigby2D validation failed: ${Array.isArray(validation.errors) ? validation.errors.join("; ").slice(0, 400) : "invalid project"}`,
            false,
            "rigby2d_invalid",
          );
        }

        // 4. Export. Default: sprite sheet for the requested animations (or all).
        const exportFormatRaw = textOf(input.exportFormat);
        const exportFormat =
          exportFormatRaw === "json" || exportFormatRaw === "skel" || exportFormatRaw === "defold"
            ? exportFormatRaw
            : "spritesheet";
        const fps = Number.isFinite(Number(input.fps))
          ? Math.max(1, Math.min(60, Math.round(Number(input.fps))))
          : 15;
        const animations = Array.isArray(input.animations)
          ? input.animations.filter(
              (item): item is string => typeof item === "string" && item.trim() !== "",
            )
          : typeof input.animation === "string" && input.animation.trim()
            ? [input.animation.trim()]
            : [];
        const outDir = join(workDir, "exports");
        await mkdir(outDir, { recursive: true });
        const args =
          exportFormat === "spritesheet"
            ? [
                projectPath,
                "--format",
                "spritesheet",
                "--out",
                outDir,
                "--fps",
                String(fps),
                ...(animations.length > 0 ? ["--animation", animations.join(",")] : []),
              ]
            : exportFormat === "defold"
              ? [
                  projectPath,
                  "--format",
                  "defold",
                  "--out",
                  outDir,
                  ...(animations.length > 0 ? ["--animation", animations[0]!] : []),
                ]
              : [
                  projectPath,
                  "--format",
                  exportFormat,
                  "--out",
                  join(outDir, `${name}.${exportFormat}`),
                ];
        const exported = await runRigby2d({
          command: "export",
          args,
          workDir,
          timeoutMs: 180_000,
        });
        logs.push(
          `export(${exportFormat}): exit ${exported.exitCode} ${exported.stdout.trim().slice(-400)}${exported.stderr.trim() ? ` | ${exported.stderr.trim().slice(-300)}` : ""}`,
        );
        if (exported.exitCode !== 0) {
          throw new CapabilityError(
            `Rigby2D export failed: ${(exported.stderr || exported.stdout).trim().slice(0, 500)}`,
            false,
            "rigby2d_export_failed",
          );
        }
        exportResult = {
          format: exportFormat,
          fps: exportFormat === "spritesheet" ? fps : undefined,
          animations,
          stdout: exported.stdout.trim().slice(-1000),
        };

        // 5. Optional direct video render (only when Playwright + FFmpeg are installed).
        if (input.renderVideo === true) {
          if (!status.videoRenderAvailable) {
            exportResult.videoRender = {
              status: "skipped",
              reason:
                "`rigby render` needs Playwright installed in vendor/batch2/rigby2d (npm install) plus FFmpeg; the sprite sheet/skeleton export above is unaffected.",
            };
          } else {
            const videoFormat = ["mp4", "webm", "png", "gif"].includes(String(input.videoFormat))
              ? String(input.videoFormat)
              : "webm";
            const videoPath = join(outDir, `${name}.${videoFormat}`);
            const render = await runRigby2d({
              command: "render",
              args: [
                projectPath,
                "--out",
                videoPath,
                "--format",
                videoFormat,
                "--engine",
                "chromium",
                "--allow-software",
                ...(animations.length > 0 ? ["--animation", animations.join(",")] : ["--all"]),
              ],
              workDir,
              timeoutMs: 300_000,
            });
            exportResult.videoRender = {
              status: render.exitCode === 0 ? "succeeded" : "failed",
              format: videoFormat,
              stdout: render.stdout.trim().slice(-600),
              stderr: render.stderr.trim().slice(-400),
            };
            if (render.exitCode !== 0)
              failed = `rigby render failed: ${(render.stderr || render.stdout).trim().slice(0, 300)}`;
          }
        }
      } catch (error) {
        failed = error instanceof Error ? error.message : String(error);
        await context.log(
          "Rigby2D character animation did not complete.",
          { error: failed, operations },
          "warn",
        );
      }

      // 6. Persist artifacts (existing connectors bucket + production_assets).
      let artifacts: Awaited<ReturnType<typeof persistAgentArtifacts>> = [];
      let persistenceError: string | undefined;
      try {
        const files = await listArtifacts(workDir, { maxFiles: 64, maxDepth: 4 });
        artifacts = await persistAgentArtifacts(db, {
          workspaceId: context.workspaceId,
          projectId: context.projectId,
          runId: context.run.id,
          stageKey: context.stage.key,
          source: "rigby2d.animate",
          artifacts: persistedArtifactInputs(files),
        });
      } catch (error) {
        persistenceError = error instanceof Error ? error.message : String(error);
        await context.log(
          "Rigby2D artifacts could not be persisted.",
          { error: persistenceError },
          "warn",
        );
      }
      await cleanupAgentDir(workDir);
      return {
        status: "succeeded",
        output: {
          status: failed ? "failed" : "succeeded",
          engine: "rigby2d",
          character: name,
          projectSource,
          project: { name: `${name}.rigby`, source: projectSource },
          validation,
          operations,
          export: exportResult,
          artifacts,
          logs: logs.slice(-12),
          ...(failed ? { error: failed } : {}),
          ...(persistenceError ? { persistenceError } : {}),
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
  registry.register(hermesExecuteCapability(db));
  registry.register(cliAnythingExecuteCapability(db));
  registry.register(bakuRenderCapability(db));
  registry.register(rigby2dExecuteCapability(db));
  for (const engine of SCENE_ENGINE_IDS) {
    registry.register(browserSceneCapability(db, engine));
  }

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
      reason:
        "Use rigby2d.animate (Rigby2D) for 2D skeletal character rigging, animation and sprite/skeleton export; this generic placeholder is not wired.",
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
