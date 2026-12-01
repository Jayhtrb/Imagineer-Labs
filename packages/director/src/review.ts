import { buildComposition, estimateSpeechSeconds, fitText } from "./compile";
import { PLATFORM_PRESETS } from "./presets";
import {
  creativeDocumentSchema,
  type CastMember,
  type Concept,
  type CreativeDocument,
  type Hook,
  type Narration,
  type Storyboard,
  type StoryboardScene,
  type Variation,
} from "./schemas";

export interface ReviewIssue {
  level: "error" | "warning" | "info";
  sceneId?: string;
  message: string;
}

export interface ReviewResult {
  issues: ReviewIssue[];
  /** No blocking errors: the storyboard can be approved. */
  canApprove: boolean;
  totalSeconds: number;
  narrationWords: number;
  speakers: string[];
}

/** Pre-approval review: everything a producer should check before building the composition. */
export function reviewDocument(doc: CreativeDocument): ReviewResult {
  const issues: ReviewIssue[] = [];
  const sb = doc.storyboard;
  if (!sb) {
    return {
      issues: [{ level: "error", message: "There is no storyboard yet." }],
      canApprove: false,
      totalSeconds: 0,
      narrationWords: 0,
      speakers: [],
    };
  }
  const preset = PLATFORM_PRESETS[doc.brief.platform];
  const built = buildComposition(doc);
  if (!built.validation.success) {
    for (const e of built.validation.errors.slice(0, 5))
      issues.push({
        level: "error",
        message: `Composition is invalid at ${e.path || "(root)"}: ${e.message}`,
      });
  }
  const totalSeconds = built.validation.success
    ? built.composition.scenes.reduce(
        (s, sc, i) =>
          s + sc.durationInFrames - (i > 0 ? (sc.transitionIn?.durationInFrames ?? 0) : 0),
        0,
      ) / built.composition.fps
    : sb.scenes.reduce((s, sc) => s + sc.durationSeconds, 0);

  if (totalSeconds < preset.minSeconds || totalSeconds > preset.maxSeconds) {
    issues.push({
      level: "warning",
      message: `${totalSeconds.toFixed(1)}s is outside ${preset.name}'s ${preset.minSeconds}–${preset.maxSeconds}s range.`,
    });
  }
  if (
    Math.abs(totalSeconds - doc.brief.durationSeconds) >
    Math.max(3, doc.brief.durationSeconds * 0.25)
  ) {
    issues.push({
      level: "info",
      message: `Runs ${totalSeconds.toFixed(1)}s against a ${doc.brief.durationSeconds}s target. Use "Fit to target" to rebalance.`,
    });
  }
  const first = sb.scenes[0]!;
  if (first.durationSeconds > preset.hookSeconds * 2) {
    issues.push({
      level: "warning",
      sceneId: first.id,
      message: `The hook scene lasts ${first.durationSeconds}s; ${preset.name} viewers decide within ~${preset.hookSeconds}s.`,
    });
  }

  const castNames = new Set(doc.cast.map((c) => c.speaker));
  let narrationWords = 0;
  const speakers = new Set<string>();
  for (const scene of sb.scenes) {
    if (scene.narration) {
      narrationWords += scene.narration.text.split(/\s+/).filter(Boolean).length;
      speakers.add(scene.narration.speaker);
      const extra = built.extended[scene.id];
      if (extra)
        issues.push({
          level: "warning",
          sceneId: scene.id,
          message: `Narration needs ~${estimateSpeechSeconds(scene.narration).toFixed(1)}s; the scene will be extended by ${extra}s.`,
        });
      if (!castNames.has(scene.narration.speaker))
        issues.push({
          level: "warning",
          sceneId: scene.id,
          message: `Speaker "${scene.narration.speaker}" is not in the cast.`,
        });
    }
    const headline = fitText(scene.visual.headline, 1600, 80, 3);
    if (headline.fontSize < 50)
      issues.push({
        level: "warning",
        sceneId: scene.id,
        message: `The headline is long and will be set small; consider shortening it.`,
      });
    if (["bullets", "steps"].includes(scene.visual.layout) && !scene.visual.items?.length) {
      issues.push({
        level: "info",
        sceneId: scene.id,
        message: `A ${scene.visual.layout} layout works best with list items.`,
      });
    }
  }
  for (const member of doc.cast) {
    if (speakers.has(member.speaker) && !member.voice) {
      issues.push({
        level: "warning",
        message: `No voice chosen for "${member.speaker}" yet — narration can't be generated for them until one is assigned.`,
      });
    }
  }
  return {
    issues,
    canApprove: !issues.some((i) => i.level === "error"),
    totalSeconds,
    narrationWords,
    speakers: [...speakers],
  };
}

// ─── Pure document edits (each result becomes a new version) ───────────────

function validated(doc: CreativeDocument): CreativeDocument {
  return creativeDocumentSchema.parse(doc);
}

export function addConcepts(doc: CreativeDocument, concepts: Concept[]): CreativeDocument {
  const next = { ...doc, concepts: [...doc.concepts, ...concepts].slice(-10) };
  if (!next.selectedConceptId && concepts[0]) {
    next.selectedConceptId = concepts[0].id;
    next.selectedHookId = concepts[0].hooks[0]?.id;
  }
  return validated(next);
}

export function selectHook(
  doc: CreativeDocument,
  conceptId: string,
  hookId: string,
): CreativeDocument {
  const concept = doc.concepts.find((c) => c.id === conceptId);
  if (!concept?.hooks.some((h) => h.id === hookId)) throw new Error("Unknown concept or hook.");
  return validated({ ...doc, selectedConceptId: conceptId, selectedHookId: hookId });
}

export function replaceHook(
  doc: CreativeDocument,
  conceptId: string,
  hook: Hook,
): CreativeDocument {
  return validated({
    ...doc,
    concepts: doc.concepts.map((c) =>
      c.id === conceptId ? { ...c, hooks: c.hooks.map((h) => (h.id === hook.id ? hook : h)) } : c,
    ),
  });
}

export function selectedConcept(doc: CreativeDocument): { concept: Concept; hook: Hook } | null {
  const concept = doc.concepts.find((c) => c.id === doc.selectedConceptId);
  const hook = concept?.hooks.find((h) => h.id === doc.selectedHookId) ?? concept?.hooks[0];
  return concept && hook ? { concept, hook } : null;
}

export function setStoryboard(
  doc: CreativeDocument,
  storyboard: Storyboard,
  cast: CastMember[],
): CreativeDocument {
  // Keep voices already chosen for speakers that still exist.
  const previous = new Map(doc.cast.map((c) => [c.speaker, c]));
  return validated({
    ...doc,
    storyboard,
    cast: cast.map((c) => ({ ...c, voice: previous.get(c.speaker)?.voice ?? c.voice })),
  });
}

export function replaceScene(doc: CreativeDocument, scene: StoryboardScene): CreativeDocument {
  if (!doc.storyboard) throw new Error("There is no storyboard.");
  const next = {
    ...doc,
    storyboard: {
      ...doc.storyboard,
      scenes: doc.storyboard.scenes.map((s) => (s.id === scene.id ? scene : s)),
    },
  };
  return ensureCast(validated(next));
}

export function replaceNarration(
  doc: CreativeDocument,
  sceneId: string,
  narration: Narration | null,
): CreativeDocument {
  const scene = doc.storyboard?.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new Error("Unknown scene.");
  return replaceScene(doc, { ...scene, narration });
}

export function setCastVoice(
  doc: CreativeDocument,
  speaker: string,
  voice: CastMember["voice"],
): CreativeDocument {
  const exists = doc.cast.some((c) => c.speaker === speaker);
  const cast = exists
    ? doc.cast.map((c) => (c.speaker === speaker ? { ...c, voice } : c))
    : [...doc.cast, { speaker, description: undefined, voiceStyle: "neutral" as const, voice }];
  return validated({ ...doc, cast });
}

/** Adds cast entries for any narration speaker that has none. */
export function ensureCast(doc: CreativeDocument): CreativeDocument {
  const names = new Set(doc.cast.map((c) => c.speaker));
  const missing = [
    ...new Set(
      (doc.storyboard?.scenes ?? []).flatMap((s) => (s.narration ? [s.narration.speaker] : [])),
    ),
  ].filter((n) => !names.has(n));
  if (!missing.length) return doc;
  return validated({
    ...doc,
    cast: [
      ...doc.cast,
      ...missing.map((speaker) => ({
        speaker,
        description: undefined,
        voiceStyle: "neutral" as const,
      })),
    ],
  });
}

/** Rescales scene durations proportionally to hit `targetSeconds` (≥ 1.5 s per scene). */
export function fitStoryboardToDuration(storyboard: Storyboard, targetSeconds: number): Storyboard {
  const total = storyboard.scenes.reduce((s, sc) => s + sc.durationSeconds, 0);
  if (total <= 0) return storyboard;
  const ratio = targetSeconds / total;
  return {
    ...storyboard,
    scenes: storyboard.scenes.map((s) => ({
      ...s,
      durationSeconds: Math.max(1.5, Math.round(s.durationSeconds * ratio * 10) / 10),
    })),
  };
}

/** Applies a platform variation: new platform + duration, adapted hook, rebalanced scenes. */
export function applyVariation(doc: CreativeDocument, variation: Variation): CreativeDocument {
  const brief = {
    ...doc.brief,
    platform: variation.platform,
    aspect: undefined,
    durationSeconds: variation.durationSeconds,
  };
  let storyboard = doc.storyboard;
  if (storyboard) {
    storyboard = fitStoryboardToDuration(storyboard, variation.durationSeconds);
    const [first, ...rest] = storyboard.scenes;
    storyboard = {
      ...storyboard,
      scenes: [
        {
          ...first!,
          visual: { ...first!.visual, headline: variation.hook.slice(0, 120) },
          narration: first!.narration
            ? { ...first!.narration, text: variation.hook }
            : first!.narration,
        },
        ...rest,
      ],
    };
  }
  return validated({ ...doc, brief, storyboard });
}
