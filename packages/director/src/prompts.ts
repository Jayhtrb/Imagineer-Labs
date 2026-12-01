import { EMOTIONS } from "@imagineer/voice";
import { PLATFORM_PRESETS } from "./presets";
import {
  BACKGROUNDS,
  EMPHASES,
  ENTRANCES,
  HOOK_STYLES,
  LAYOUTS,
  MUSIC_MOODS,
  PALETTES,
  SCENE_PURPOSES,
  TRANSITION_TYPES,
  type Brief,
} from "./schemas";

export type DirectorTask =
  "concepts" | "hook" | "variations" | "storyboard" | "scene" | "narration";

const list = (values: readonly string[]) => values.map((v) => `"${v}"`).join(" | ");

/** First line is machine-readable so mock/test models can route by task. */
export function systemPrompt(task: DirectorTask, brief: Brief): string {
  const preset = PLATFORM_PRESETS[brief.platform];
  return [
    `TASK: ${task}`,
    "You are the AI Director of Imagineer Labs, a code-driven video studio.",
    "Videos are rendered from structured data: animated text, shapes, gradients, procedurally generated abstract artwork, music and narration. Never plan stock footage, photos, filmed shots or AI-generated video.",
    `Platform: ${preset.name} (${preset.aspect}, ${preset.pacing} pacing). ${preset.guidance}`,
    `Write all copy in language "${brief.language}". Tone: ${brief.tone}. Audience: ${brief.audience}.`,
    "On-screen text must be short and scannable. Narration is spoken at roughly 2.5 words per second.",
    "Respond with ONE JSON object only — no markdown, no commentary.",
  ].join("\n");
}

const HOOK_SHAPE = `{ "text": string (max 160 chars), "style": ${list(HOOK_STYLES)} }`;
const NARRATION_SHAPE = `{ "speaker": string, "text": string (max 800 chars), "emotion": ${list(EMOTIONS)}, "pace": number 0.7-1.3 }`;
const SCENE_SHAPE = `{
  "title": string,
  "purpose": ${list(SCENE_PURPOSES)},
  "durationSeconds": number,
  "visual": {
    "layout": ${list(LAYOUTS)},
    "headline": string (max 120 chars, ideally under 60),
    "subtext"?: string (max 200),
    "items"?: string[] (max 5, each under 60 chars; for "bullets" and "steps"),
    "stat"?: { "value": string (max 12, e.g. "73%"), "label": string } (for "stat"),
    "background": ${list(BACKGROUNDS)}
  },
  "animation": { "entrance": ${list(ENTRANCES)}, "emphasis": ${list(EMPHASES)} },
  "transition": { "type": ${list(TRANSITION_TYPES)}, "direction": "left" | "right" | "up" | "down", "durationSeconds": number 0-1.5 },
  "narration": ${NARRATION_SHAPE} | null,
  "directorNotes"?: string
}`;

const input = (data: Record<string, unknown>) => `INPUT:\n${JSON.stringify(data, null, 2)}`;

export function conceptsPrompt(brief: Brief, count: number, variant: number): string {
  return [
    input({ brief, count, variant }),
    `Create ${count} distinct creative concepts for this video. Each needs a clear angle and 3 hooks in different styles for the first ${PLATFORM_PRESETS[brief.platform].hookSeconds} seconds.`,
    `OUTPUT FORMAT:\n{ "concepts": [ { "title": string, "logline": string, "angle": string, "tone": string, "hooks": [ ${HOOK_SHAPE} ] } ] }`,
  ].join("\n\n");
}

export function hookPrompt(
  brief: Brief,
  concept: { title: string; logline: string; angle: string },
  current: string,
  instruction: string | undefined,
  variant: number,
): string {
  return [
    input({
      brief,
      concept,
      currentHook: current,
      instruction: instruction ?? "Write a stronger alternative.",
      variant,
    }),
    "Write ONE new hook for this concept that is clearly different from the current one.",
    `OUTPUT FORMAT:\n${HOOK_SHAPE}`,
  ].join("\n\n");
}

export function variationsPrompt(
  brief: Brief,
  concept: { title: string; logline: string; hook: string },
  platforms: string[],
): string {
  const presets = platforms
    .map((p) => PLATFORM_PRESETS[p as keyof typeof PLATFORM_PRESETS])
    .map((p) => ({
      platform: p.id,
      aspect: p.aspect,
      seconds: `${p.minSeconds}-${p.maxSeconds}`,
      hookSeconds: p.hookSeconds,
      guidance: p.guidance,
    }));
  return [
    input({ brief, concept, platforms: presets }),
    "Adapt the concept for each platform: rewrite the hook for that audience and format, choose a duration inside the platform range, and add a post caption and production notes.",
    `OUTPUT FORMAT:\n{ "variations": [ { "platform": string, "hook": string, "durationSeconds": number, "caption": string, "notes": string } ] }`,
  ].join("\n\n");
}

export function storyboardPrompt(
  brief: Brief,
  concept: { title: string; logline: string; angle: string },
  hook: string,
  variant: number,
): string {
  const preset = PLATFORM_PRESETS[brief.platform];
  return [
    input({ brief, concept, hook, variant }),
    [
      `Build a scene-by-scene storyboard totalling about ${brief.durationSeconds} seconds.`,
      `Scene 1 delivers the hook ("${hook}") within ${preset.hookSeconds} seconds; the last scene is a call to action${brief.callToAction ? ` ("${brief.callToAction}")` : ""}.`,
      "Use 1-3 speakers (e.g. a Narrator and an expert). Narration must fit each scene's duration.",
      "Vary layouts, entrances and transitions to keep momentum; use a cut where the beat should feel abrupt.",
    ].join(" "),
    `OUTPUT FORMAT:\n{
  "title": string,
  "palette": ${list(PALETTES)},
  "music": { "mood": ${list(MUSIC_MOODS)}, "bpm": number 60-160 },
  "cast": [ { "speaker": string, "description": string, "voiceStyle": "female" | "male" | "neutral" } ],
  "scenes": [ ${SCENE_SHAPE} ]
}`,
  ].join("\n\n");
}

export function scenePrompt(
  brief: Brief,
  storyboard: unknown,
  sceneIndex: number,
  instruction: string | undefined,
  variant: number,
): string {
  return [
    input({
      brief,
      storyboard,
      sceneIndex,
      instruction: instruction ?? "Make this scene more compelling.",
      variant,
    }),
    `Rewrite ONLY scene ${sceneIndex + 1} so it fits the surrounding scenes. Keep its role in the story unless the instruction says otherwise.`,
    `OUTPUT FORMAT:\n${SCENE_SHAPE}`,
  ].join("\n\n");
}

export function narrationPrompt(
  brief: Brief,
  scene: unknown,
  speakers: string[],
  instruction: string | undefined,
  variant: number,
): string {
  return [
    input({
      brief,
      scene,
      speakers,
      instruction: instruction ?? "Rewrite the narration so it sounds natural when spoken.",
      variant,
    }),
    "Rewrite ONLY the narration for this scene. It must fit the scene's duration at about 2.5 words per second. Pick a speaker from the list unless the instruction asks for a new one.",
    `OUTPUT FORMAT:\n${NARRATION_SHAPE}`,
  ].join("\n\n");
}
