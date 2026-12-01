import { runStructured, type DirectorLLM, type StructuredResult } from "./llm";
import { PLATFORM_PRESETS, type PlatformId } from "./presets";
import {
  conceptsPrompt,
  hookPrompt,
  narrationPrompt,
  scenePrompt,
  storyboardPrompt,
  systemPrompt,
  variationsPrompt,
} from "./prompts";
import {
  conceptsResponseSchema,
  hookDraftSchema,
  narrationSchema,
  nextId,
  sceneDraftSchema,
  storyboardResponseSchema,
  variationsResponseSchema,
  type Brief,
  type CastMember,
  type Concept,
  type Hook,
  type Narration,
  type Storyboard,
  type StoryboardScene,
  type Variation,
} from "./schemas";

/**
 * Director operations. Each one is a single, independent model call, so any
 * hook, scene or narration line can be regenerated without rebuilding the rest.
 */

export interface OperationOptions {
  temperature?: number;
  /** Changes on each "regenerate" so models (and the mock) return a fresh alternative. */
  variant?: number;
}

type Meta = Omit<StructuredResult<unknown>, "value">;

export async function generateConcepts(
  llms: readonly DirectorLLM[],
  brief: Brief,
  existing: readonly Concept[] = [],
  options: OperationOptions & { count?: number } = {},
): Promise<{ concepts: Concept[] } & Meta> {
  const count = options.count ?? 3;
  const { value, ...meta } = await runStructured(llms, {
    task: "concepts",
    system: systemPrompt("concepts", brief),
    prompt: conceptsPrompt(brief, count, options.variant ?? 0),
    schema: conceptsResponseSchema,
    temperature: options.temperature,
    maxTokens: 2500,
  });
  const used = existing.map((c) => c.id);
  const concepts = value.concepts.slice(0, count).map((draft) => {
    const id = nextId("c", used);
    used.push(id);
    return { ...draft, id, hooks: draft.hooks.map((h, i) => ({ ...h, id: `h${i + 1}` })) };
  });
  return { concepts, ...meta };
}

export async function regenerateHook(
  llms: readonly DirectorLLM[],
  brief: Brief,
  concept: Concept,
  hookId: string,
  instruction?: string,
  options: OperationOptions = {},
): Promise<{ hook: Hook } & Meta> {
  const current = concept.hooks.find((h) => h.id === hookId);
  if (!current) throw new Error(`Unknown hook "${hookId}".`);
  const { value, ...meta } = await runStructured(llms, {
    task: "hook",
    system: systemPrompt("hook", brief),
    prompt: hookPrompt(brief, concept, current.text, instruction, options.variant ?? 1),
    schema: hookDraftSchema,
    temperature: options.temperature,
    maxTokens: 400,
  });
  return { hook: { ...value, id: hookId }, ...meta };
}

export async function generateVariations(
  llms: readonly DirectorLLM[],
  brief: Brief,
  concept: Concept,
  hook: Hook,
  platforms: readonly PlatformId[],
  existing: readonly Variation[] = [],
  options: OperationOptions = {},
): Promise<{ variations: Variation[] } & Meta> {
  const { value, ...meta } = await runStructured(llms, {
    task: "variations",
    system: systemPrompt("variations", brief),
    prompt: variationsPrompt(
      brief,
      { title: concept.title, logline: concept.logline, hook: hook.text },
      [...platforms],
    ),
    schema: variationsResponseSchema,
    temperature: options.temperature,
    maxTokens: 2000,
  });
  const used = existing.map((v) => v.id);
  const variations = value.variations
    .filter((v) => platforms.includes(v.platform))
    .map((v) => {
      const preset = PLATFORM_PRESETS[v.platform];
      const id = nextId("v", used);
      used.push(id);
      return {
        ...v,
        id,
        conceptId: concept.id,
        durationSeconds: Math.min(
          preset.maxSeconds,
          Math.max(preset.minSeconds, v.durationSeconds),
        ),
      };
    });
  return { variations, ...meta };
}

export async function generateStoryboard(
  llms: readonly DirectorLLM[],
  brief: Brief,
  concept: Concept,
  hook: Hook,
  options: OperationOptions = {},
): Promise<{ storyboard: Storyboard; cast: CastMember[] } & Meta> {
  const { value, ...meta } = await runStructured(llms, {
    task: "storyboard",
    system: systemPrompt("storyboard", brief),
    prompt: storyboardPrompt(brief, concept, hook.text, options.variant ?? 0),
    schema: storyboardResponseSchema,
    temperature: options.temperature,
    maxTokens: 6000,
  });
  const { cast: castDraft, ...board } = value;
  const storyboard: Storyboard = {
    ...board,
    scenes: board.scenes.map((s, i) => ({ ...s, id: `s${i + 1}` })),
  };

  // Every speaker used in narration gets a cast entry.
  const cast = new Map(castDraft.map((c) => [c.speaker, c as CastMember]));
  for (const scene of storyboard.scenes) {
    if (scene.narration && !cast.has(scene.narration.speaker)) {
      cast.set(scene.narration.speaker, {
        speaker: scene.narration.speaker,
        description: undefined,
        voiceStyle: "neutral",
      });
    }
  }
  return { storyboard, cast: [...cast.values()].slice(0, 8), ...meta };
}

export async function regenerateScene(
  llms: readonly DirectorLLM[],
  brief: Brief,
  storyboard: Storyboard,
  sceneId: string,
  instruction?: string,
  options: OperationOptions = {},
): Promise<{ scene: StoryboardScene } & Meta> {
  const index = storyboard.scenes.findIndex((s) => s.id === sceneId);
  if (index < 0) throw new Error(`Unknown scene "${sceneId}".`);
  const { value, ...meta } = await runStructured(llms, {
    task: "scene",
    system: systemPrompt("scene", brief),
    prompt: scenePrompt(brief, storyboard, index, instruction, options.variant ?? 1),
    schema: sceneDraftSchema,
    temperature: options.temperature,
    maxTokens: 1500,
  });
  return { scene: { ...value, id: sceneId }, ...meta };
}

export async function regenerateNarration(
  llms: readonly DirectorLLM[],
  brief: Brief,
  storyboard: Storyboard,
  sceneId: string,
  speakers: readonly string[],
  instruction?: string,
  options: OperationOptions = {},
): Promise<{ narration: Narration } & Meta> {
  const scene = storyboard.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new Error(`Unknown scene "${sceneId}".`);
  const { value, ...meta } = await runStructured(llms, {
    task: "narration",
    system: systemPrompt("narration", brief),
    prompt: narrationPrompt(brief, scene, [...speakers], instruction, options.variant ?? 1),
    schema: narrationSchema,
    temperature: options.temperature,
    maxTokens: 800,
  });
  return { narration: value, ...meta };
}
