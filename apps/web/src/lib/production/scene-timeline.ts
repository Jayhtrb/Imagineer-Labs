import type { Composition } from "@imagineer/video-core";
import { getCompositionDuration, getSceneSpans } from "@imagineer/video-core";

export interface SceneSlot {
  sceneId: string;
  sceneIndex: number;
  startFrame: number;
  endFrame: number;
  frames: number;
}

/**
 * Non-overlapping frame slots covering the composition exactly.
 *
 * A scene with transitionIn overlaps the previous scene's tail; for mixed
 * assembly we partition the timeline at the incoming scene's start. Scene
 * clips are rendered at exactly these slot lengths, so concatenating them (or
 * trimming the base render to the same boundaries) always reproduces the
 * composition's frame count and audio/subtitle alignment.
 */
export function getSceneSlots(composition: Pick<Composition, "scenes">): SceneSlot[] {
  const total = getCompositionDuration(composition);
  const spans = getSceneSpans(composition);
  const slots: SceneSlot[] = [];
  for (let i = 0; i < composition.scenes.length; i++) {
    const scene = composition.scenes[i]!;
    const startFrame = i === 0 ? 0 : spans[i]!.start;
    const endFrame = i === composition.scenes.length - 1 ? total : spans[i + 1]!.start;
    if (!(endFrame > startFrame)) {
      throw new Error(
        `Scene "${scene.id}" has an invalid timeline slot ${startFrame}..${endFrame}.`,
      );
    }
    slots.push({
      sceneId: scene.id,
      sceneIndex: i,
      startFrame,
      endFrame,
      frames: endFrame - startFrame,
    });
  }
  return slots;
}

export interface BrowserSceneClipRef {
  sceneId: string;
  sceneIndex?: number;
  engine?: string;
  browserJobId?: string;
  storageBucket?: string;
  storagePath?: string;
  startFrame?: number;
  endFrame?: number;
  frames?: number;
  /** Wave 1.3 Browser Studio provenance for QA multi-frame inspection lookup. */
  studioProjectId?: string;
  studioVersionId?: string;
}

export interface AssemblyClip {
  bucket: string;
  path: string;
  browserJobId?: string;
  engine?: string;
}

export interface AssemblyScene {
  sceneId: string;
  startFrame: number;
  endFrame: number;
  clip?: AssemblyClip;
  /** Wave 1.4: composition transition entering this scene (applied across mixed-engine boundaries by the render worker's xfade chain). */
  transitionIn?: {
    type: "fade" | "slide" | "wipe" | "zoom";
    durationInFrames: number;
  };
}

export interface AssemblySpec {
  version: 1;
  totalFrames: number;
  fps: number;
  width: number;
  height: number;
  scenes: AssemblyScene[];
}

export function buildAssemblySpec(
  composition: Composition,
  clips: readonly BrowserSceneClipRef[],
): AssemblySpec {
  const slots = getSceneSlots(composition);
  const byScene = new Map<string, BrowserSceneClipRef>();
  for (const clip of clips) {
    if (byScene.has(clip.sceneId)) {
      throw new Error(`Duplicate browser scene clip for "${clip.sceneId}".`);
    }
    if (!clip.storagePath) {
      throw new Error(`Browser scene clip for "${clip.sceneId}" has no storage path.`);
    }
    byScene.set(clip.sceneId, clip);
  }
  const known = new Set(slots.map((slot) => slot.sceneId));
  for (const sceneId of byScene.keys()) {
    if (!known.has(sceneId)) {
      throw new Error(`Browser scene clip "${sceneId}" is not part of the composition.`);
    }
  }
  return {
    version: 1,
    totalFrames: getCompositionDuration(composition),
    fps: composition.fps,
    width: composition.width,
    height: composition.height,
    scenes: slots.map((slot) => {
      const clip = byScene.get(slot.sceneId);
      const transition =
        slot.sceneIndex > 0 ? composition.scenes[slot.sceneIndex]?.transitionIn : undefined;
      // Only non-cut transitions are carried; the render worker clamps duration
      // to the adjacent slot sizes and preserves the total frame count.
      const transitionIn =
        transition && transition.durationInFrames > 0
          ? {
              type: transition.type as "fade" | "slide" | "wipe" | "zoom",
              durationInFrames: Math.max(1, Math.round(transition.durationInFrames)),
            }
          : undefined;
      return {
        sceneId: slot.sceneId,
        startFrame: slot.startFrame,
        endFrame: slot.endFrame,
        ...(transitionIn ? { transitionIn } : {}),
        ...(clip
          ? {
              clip: {
                bucket: clip.storageBucket ?? "browser-renders",
                path: clip.storagePath!,
                ...(clip.browserJobId ? { browserJobId: clip.browserJobId } : {}),
                ...(clip.engine ? { engine: clip.engine } : {}),
              },
            }
          : {}),
      };
    }),
  };
}

/**
 * Splits the browser-rendered portion of a storyboard's scenes across the
 * selected scene engines. When image generation is also selected and there are
 * enough scenes, the last scene is reserved for a generated still. Allocation
 * uses the ACTUAL storyboard scene count, so a planner returning a different
 * count than the blueprint estimate still gets a valid contiguous split.
 */
export function allocateSceneIndexes(input: {
  sceneCount: number;
  engineCount: number;
  engineIndex: number;
  reserveSceneForImages: boolean;
}): number[] {
  const total = Math.max(0, Math.floor(input.sceneCount));
  const engineCount = Math.max(1, Math.floor(input.engineCount));
  const engineIndex = Math.max(0, Math.min(engineCount - 1, Math.floor(input.engineIndex)));
  const reserve = input.reserveSceneForImages && total >= engineCount + 1 ? 1 : 0;
  const browserSceneCount = Math.max(0, total - reserve);
  const base = Math.floor(browserSceneCount / engineCount);
  const remainder = browserSceneCount % engineCount;
  const start = engineIndex * base + Math.min(engineIndex, remainder);
  const count = base + (engineIndex < remainder ? 1 : 0);
  return Array.from({ length: count }, (_, offset) => start + offset);
}
