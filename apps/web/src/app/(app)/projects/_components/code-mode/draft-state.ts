import {
  analyzeDraft,
  deepEqual,
  extractScope,
  followScope,
  formatJson,
  mergeThreeWay,
  type DraftAnalysis,
  type Scope,
} from "@imagineer/code-mode";
import { parseComposition, type Composition } from "@imagineer/video-core";

/**
 * Pure state for Code Mode's draft and its synchronisation with saved
 * revisions (Creative Mode saves, narration placement, other tabs or people).
 *
 * Rules:
 * - The draft is always *based on* one saved revision.
 * - A newer saved revision is adopted silently only if the draft is clean.
 *   Otherwise it waits in `incoming` until the user merges or discards —
 *   neither side is ever overwritten silently.
 * - Applying an AI/script proposal to a draft that changed meanwhile merges
 *   instead of replacing, and keeps the user's newer edits on conflicts.
 */

export type ChangeOrigin = "code" | "ai_assistant" | "script";

export interface SavedVersion {
  revision: number;
  composition: Composition | null;
  /** Stored spec as text (shown when it no longer validates). */
  specText: string;
  lastChangeSource: string;
  lastChangeSummary: string | null;
}

export interface Conflict {
  path: string;
  mine: unknown;
  theirs: unknown;
}

export interface DraftState {
  scope: Scope;
  baseRevision: number;
  /** The saved composition the draft is based on. */
  base: Composition | null;
  baseText: string;
  /** The full composition the current scope's text was cut from. */
  scopeBase: Composition | null;
  text: string;
  /** What produced the current draft (for history labels). */
  origin: { source: ChangeOrigin; summary: string; text: string } | null;
  /** A newer saved revision waiting to be merged. */
  incoming: SavedVersion | null;
  /** Conflicts from the last merge (resolved in favour of `prefer`). */
  conflicts: Conflict[];
}

export function scopeText(c: Composition | null, scope: Scope, fallback: string): string {
  if (!c) return fallback;
  const value = extractScope(c, scope);
  return value === null ? formatJson(c) : formatJson(value);
}

function scopeFor(scope: Scope, c: Composition | null): Scope {
  return scope.kind === "scene" && !c?.scenes.some((s) => s.id === scope.sceneId)
    ? { kind: "composition" }
    : scope;
}

export function initDraft(saved: SavedVersion, scope: Scope = { kind: "composition" }): DraftState {
  const s = scopeFor(scope, saved.composition);
  return {
    scope: s,
    baseRevision: saved.revision,
    base: saved.composition,
    baseText: saved.specText,
    scopeBase: saved.composition,
    text: scopeText(saved.composition, s, saved.specText),
    origin: null,
    incoming: null,
    conflicts: [],
  };
}

export function analyze(state: DraftState): DraftAnalysis {
  return analyzeDraft(state.text, state.scope, state.scopeBase);
}

export function isDirty(state: DraftState, analysis: DraftAnalysis): boolean {
  if (!analysis.ok) return state.text !== scopeText(state.base, state.scope, state.baseText);
  return !deepEqual(analysis.composition, state.base);
}

export function setText(state: DraftState, text: string): DraftState {
  // Unchanged text keeps the same state object (no re-render, no re-analysis).
  return state.text === text ? state : { ...state, text };
}

/** A saved revision arrived (page refresh after any save). */
export function receiveSaved(
  state: DraftState,
  saved: SavedVersion,
  analysis: DraftAnalysis,
): DraftState {
  if (saved.revision <= state.baseRevision) return state;
  if (!isDirty(state, analysis)) return initDraft(saved, state.scope);
  return { ...state, incoming: saved };
}

export type MergeOutcome =
  | { ok: true; state: DraftState; conflicts: Conflict[] }
  | { ok: false; error: string; details?: string[] };

/** Re-applies my unsaved changes on top of the incoming revision. */
export function mergeIncoming(
  state: DraftState,
  analysis: DraftAnalysis,
  prefer: "theirs" | "mine" = "theirs",
): MergeOutcome {
  const incoming = state.incoming;
  if (!incoming) return { ok: false, error: "There is nothing to merge." };
  if (!incoming.composition || !state.base)
    return { ok: false, error: "The latest version has errors; open it and fix them first." };
  if (!analysis.ok)
    return { ok: false, error: "Fix the errors in your draft before merging, or discard it." };

  const { merged, conflicts } = mergeThreeWay(
    state.base,
    analysis.composition,
    incoming.composition,
    prefer,
  );
  const result = parseComposition(merged);
  if (!result.success) {
    return {
      ok: false,
      error: "Your changes and the latest version can't be combined automatically.",
      details: result.errors.slice(0, 6).map((e) => `${e.path || "(root)"}: ${e.message}`),
    };
  }
  const scope = followScope(state.scope, analysis.composition, result.composition);
  return {
    ok: true,
    conflicts,
    state: {
      ...state,
      scope,
      baseRevision: incoming.revision,
      base: incoming.composition,
      baseText: incoming.specText,
      scopeBase: result.composition,
      text: scopeText(result.composition, scope, incoming.specText),
      incoming: null,
      conflicts,
    },
  };
}

/** Keeps my draft as-is but bases it on the incoming revision (an explicit overwrite on save). */
export function keepMine(state: DraftState, analysis: DraftAnalysis): DraftState {
  const incoming = state.incoming;
  if (!incoming || !analysis.ok) return state;
  return {
    ...state,
    baseRevision: incoming.revision,
    base: incoming.composition,
    baseText: incoming.specText,
    scopeBase: analysis.composition,
    text: scopeText(analysis.composition, state.scope, state.text),
    incoming: null,
    conflicts: [],
  };
}

/** Throws away the draft (adopting the incoming revision, if any). */
export function discardDraft(state: DraftState): DraftState {
  const target: SavedVersion = state.incoming ?? {
    revision: state.baseRevision,
    composition: state.base,
    specText: state.baseText,
    lastChangeSource: "",
    lastChangeSummary: null,
  };
  return initDraft(target, state.scope);
}

export function switchScope(
  state: DraftState,
  analysis: DraftAnalysis,
  scope: Scope,
): { ok: true; state: DraftState } | { ok: false; error: string } {
  if (!analysis.ok && isDirty(state, analysis))
    return { ok: false, error: "Fix the errors in this view (or discard them) before switching." };
  const working = analysis.ok ? analysis.composition : state.base;
  const next = scopeFor(scope, working);
  return {
    ok: true,
    state: {
      ...state,
      scope: next,
      scopeBase: working,
      text: scopeText(working, next, state.baseText),
    },
  };
}

/** Restores the last valid draft after a broken edit. */
export function revertToValid(state: DraftState, lastValid: Composition): DraftState {
  const scope = scopeFor(state.scope, lastValid);
  return {
    ...state,
    scope,
    scopeBase: lastValid,
    text: scopeText(lastValid, scope, state.baseText),
  };
}

/**
 * Applies a reviewed proposal. `requestedFrom` is the draft composition the
 * proposal was computed from; if the user kept typing since, their newer edits
 * are merged in and win any conflicts.
 */
export function applyProposal(
  state: DraftState,
  analysis: DraftAnalysis,
  proposal: {
    composition: Composition;
    requestedFrom: Composition;
    source: ChangeOrigin;
    summary: string;
  },
): MergeOutcome {
  let next = proposal.composition;
  let conflicts: Conflict[] = [];
  if (!analysis.ok || !deepEqual(analysis.composition, proposal.requestedFrom)) {
    if (!analysis.ok)
      return {
        ok: false,
        error: "Your draft has errors now. Fix or revert them, then apply the change.",
      };
    const merged = mergeThreeWay(
      proposal.requestedFrom,
      proposal.composition,
      analysis.composition,
    );
    const result = parseComposition(merged.merged);
    if (!result.success)
      return { ok: false, error: "Your draft changed and the proposal no longer fits. Ask again." };
    next = result.composition;
    conflicts = merged.conflicts;
  }
  const scope = followScope(state.scope, analysis.ok ? analysis.composition : next, next);
  const text = scopeText(next, scope, state.baseText);
  return {
    ok: true,
    conflicts,
    state: {
      ...state,
      scope,
      scopeBase: next,
      text,
      origin: { source: proposal.source, summary: proposal.summary, text },
      conflicts,
    },
  };
}

/**
 * After a successful save. `saved` is exactly what was sent — the user may have
 * kept typing while it was in flight, and those edits must stay unsaved.
 */
export function markSaved(state: DraftState, saved: Composition, revision: number): DraftState {
  return {
    ...state,
    baseRevision: revision,
    base: saved,
    baseText: formatJson(saved),
    origin: state.origin && deepEqual(analyze(state).composition, saved) ? null : state.origin,
    incoming: state.incoming && state.incoming.revision > revision ? state.incoming : null,
    conflicts: [],
  };
}

/** The change source + summary to record for a save. */
export function saveLabel(state: DraftState): { source: ChangeOrigin; summary: string } {
  if (state.origin && state.origin.text === state.text)
    return { source: state.origin.source, summary: state.origin.summary };
  return { source: "code", summary: "Edited in Code Mode" };
}
