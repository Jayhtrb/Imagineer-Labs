/**
 * Wave 1 browser scene engines. These are executable tools selected by the AI
 * Director (through the capability catalogue) and assigned to scene_production
 * stages. Each renders deterministic scene clips through the isolated browser
 * renderer and is assembled by the render worker with the composition's audio
 * and subtitles.
 */
export const SCENE_ENGINE_IDS = [
  "huashu.motion",
  "papercraft.scene",
  "lineart.animation",
  "hyperframes.render",
  "browser.studio",
  "explainer.video",
] as const;

export type SceneEngineId = (typeof SCENE_ENGINE_IDS)[number];

export const SCENE_ENGINE_LABELS: Record<SceneEngineId, string> = {
  "huashu.motion": "Huashu Art Motion",
  "papercraft.scene": "Papercraft pop-up scene",
  "lineart.animation": "Line Art ink animation",
  "hyperframes.render": "HyperFrames HTML composition",
  "browser.studio": "AI Browser Studio",
  "explainer.video": "Explainer Video (132 styles)",
};

export function isSceneEngineId(value: unknown): value is SceneEngineId {
  return typeof value === "string" && (SCENE_ENGINE_IDS as readonly string[]).includes(value);
}
