import type { Brief, StoryboardScene } from "@imagineer/director";
import { z } from "zod";
import { ASPECT_RATIOS, type AspectRatio } from "./types";

/**
 * Turns an AI Director scene's visual direction into an image prompt
 * proposal. Deterministic and offline: Increment 2 adds an LLM-written
 * proposal through the API Hub, validated against the same schema. Either
 * way the result is only a *proposal* the user can edit before generating.
 */

export const promptProposalSchema = z.object({
  prompt: z.string().trim().min(1).max(4000),
  negativePrompt: z.string().trim().max(2000).nullable(),
  aspectRatio: z.enum(ASPECT_RATIOS),
  source: z.object({
    sceneId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    sceneTitle: z.string().max(120),
  }),
});
export type PromptProposal = z.infer<typeof promptProposalSchema>;

const PALETTE_WORDS: Record<string, string> = {
  brand: "deep graphite with warm orange and violet accents",
  sunset: "warm coral, amber and plum tones",
  ocean: "deep navy, teal and soft aqua tones",
  mono: "monochrome greys with a single subtle accent",
  neon: "dark background with vivid neon magenta and cyan glows",
  paper: "soft off-white paper tones with muted ink accents",
};

const BACKGROUND_WORDS: Record<string, string> = {
  solid: "minimal, uncluttered composition",
  gradient: "smooth abstract gradient atmosphere",
  radial: "soft radial light falloff toward the edges",
  glow: "gentle glowing light sources and depth",
};

/** Where on-screen text will sit, so the artwork leaves room for it. */
const LAYOUT_SPACE: Record<string, string> = {
  title: "keep the centre calm for a large headline",
  statement: "keep the centre calm for a short statement",
  bullets: "keep the left two-thirds calm for a list",
  stat: "keep the centre calm for a large number",
  split: "put the visual interest on the right half",
  steps: "keep the middle band calm for a row of steps",
  cta: "keep the centre calm for a call to action",
};

const DIRECTOR_TO_IMAGE_ASPECT: Record<string, AspectRatio> = {
  "16:9": "16:9",
  "9:16": "9:16",
  "1:1": "1:1",
  "4:5": "4:5",
};

const NEGATIVE =
  "text, letters, words, captions, logos, watermarks, signatures, user interface, distorted anatomy, low quality, blurry";

/** Collapses whitespace and strips characters that read as prompt markup. */
function clean(text: string | undefined, max: number): string {
  const safe = Array.from(text ?? "", (ch) =>
    ch.charCodeAt(0) < 32 || "<>{}`".includes(ch) ? " " : ch,
  ).join("");
  return safe.replace(/\s+/g, " ").trim().slice(0, max);
}

export function proposeScenePrompt(input: {
  brief: Pick<Brief, "idea" | "tone" | "audience" | "platform" | "aspect">;
  scene: Pick<StoryboardScene, "id" | "title" | "purpose" | "visual" | "directorNotes">;
  palette: string;
  aspectRatio?: AspectRatio;
}): PromptProposal {
  const { brief, scene } = input;
  const subject = [clean(scene.visual.headline, 120), clean(scene.visual.subtext, 200)]
    .filter(Boolean)
    .join(" — ");
  const parts = [
    `Background artwork for a ${scene.purpose} scene in a short video about: ${clean(brief.idea, 300)}.`,
    subject && `Visual theme: ${subject}.`,
    `Mood: ${clean(brief.tone, 80)}, for ${clean(brief.audience, 120)}.`,
    `Style: ${BACKGROUND_WORDS[scene.visual.background] ?? BACKGROUND_WORDS.gradient}, ${PALETTE_WORDS[input.palette] ?? PALETTE_WORDS.brand}.`,
    `Composition: ${LAYOUT_SPACE[scene.visual.layout] ?? LAYOUT_SPACE.title}.`,
    scene.directorNotes && `Director notes: ${clean(scene.directorNotes, 200)}.`,
    "No text, letters, logos or watermarks anywhere in the image.",
  ].filter(Boolean);
  return promptProposalSchema.parse({
    prompt: parts.join(" "),
    negativePrompt: NEGATIVE,
    aspectRatio: input.aspectRatio ?? DIRECTOR_TO_IMAGE_ASPECT[brief.aspect ?? "16:9"] ?? "16:9",
    source: { sceneId: scene.id, sceneTitle: clean(scene.title, 120) || scene.id },
  });
}
