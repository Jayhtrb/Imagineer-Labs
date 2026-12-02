/**
 * JSON Schema for the editor (autocomplete, hover docs, inline validation),
 * generated from the Video Engine's zod schema so it can never drift from what
 * the renderer accepts. Cross-field rules (unique ids, transition lengths,
 * asset references) can't be expressed in JSON Schema; `analyzeDraft` reports
 * those using the real `parseComposition`.
 */
import { compositionSchema, sceneSchema } from "@imagineer/video-core";
import { z } from "zod";

export const COMPOSITION_SCHEMA_URI = "https://imagineer.local/schemas/composition-v1.json";
export const SCENE_SCHEMA_URI = "https://imagineer.local/schemas/scene-v1.json";

/** Hover documentation by property name. */
const DOCS: Record<string, string> = {
  schemaVersion: "Composition schema version. Always 1.",
  fps: "Frames per second. All timings below are in frames.",
  durationInFrames: "Length in frames (seconds × fps).",
  from: "Start frame, relative to the scene start.",
  layers: "Drawn back to front: later layers are on top.",
  enter: "Entrance preset (fade, slideUp, pop, zoom, blur…).",
  exit: "Exit preset, played at the end of the layer.",
  animations: "Keyframed properties. Each keyframe's easing applies until the next keyframe.",
  keyframes: "Frames are relative to the layer start.",
  property: "x, y, opacity, scale, scaleX, scaleY, rotation, width, height or blur.",
  easing: "linear, easeIn, easeOut, easeInOut, easeOutBack, easeOutElastic or step.",
  transitionIn: "Overlaps the end of the previous scene (ignored on the first scene).",
  typewriterFrames: "Reveal the text character by character over this many frames.",
  drawFrames: "Animate drawing the shape's stroke over this many frames.",
  anchorX: "Pivot as a fraction of the layer box (0.5 = centre).",
  anchorY: "Pivot as a fraction of the layer box (0.5 = centre).",
  assets: "Images and audio referenced by id from layers and audio tracks.",
  audio: "Audio tracks. Voiceover and dialogue duck the music bus.",
  sceneId: "Anchor a track to a scene so it follows scene edits.",
  subtitles: "Cues in global frames; always exported as a subtitle track.",
  fill: "A color (#ff6b1a, rgba(...)) or a linear/radial gradient.",
  background: "A color or gradient.",
};

type JsonSchema = Record<string, unknown>;

function annotate(node: unknown): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach(annotate);
    return;
  }
  const obj = node as JsonSchema;
  const props = obj.properties as Record<string, JsonSchema> | undefined;
  if (props) {
    for (const [key, schema] of Object.entries(props)) {
      if (DOCS[key] && !schema.description) schema.description = DOCS[key];
    }
  }
  for (const value of Object.values(obj)) annotate(value);
}

function build(schema: z.ZodType, id: string): JsonSchema {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema;
  annotate(json);
  return { ...json, $id: id };
}

let cache: { composition: JsonSchema; scene: JsonSchema } | null = null;

export function compositionJsonSchemas() {
  cache ??= {
    composition: build(compositionSchema, COMPOSITION_SCHEMA_URI),
    scene: build(sceneSchema, SCENE_SCHEMA_URI),
  };
  return cache;
}
