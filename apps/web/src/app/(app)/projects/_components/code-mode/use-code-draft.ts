"use client";

import { parseScopeKey, type Scope } from "@imagineer/code-mode";
import type { Composition } from "@imagineer/video-core";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  analyze,
  applyProposal,
  discardDraft,
  initDraft,
  isDirty,
  keepMine,
  markSaved,
  mergeIncoming,
  receiveSaved,
  revertToValid,
  setText,
  switchScope,
  type ChangeOrigin,
  type DraftState,
  type MergeOutcome,
  type SavedVersion,
} from "./draft-state";

const STORAGE_PREFIX = "imagineer:code-draft:";

export interface RecoveredDraft {
  baseRevision: number;
  scopeKey: string;
  text: string;
  savedAt: number;
}

/**
 * What was in storage when this page first rendered on the client. Cached per
 * composition so the autosave below never shows up as a "recovery" of itself.
 */
const recoveryCache = new Map<string, RecoveredDraft | null>();
const recoveryListeners = new Set<() => void>();

function readRecovery(compositionId: string): RecoveredDraft | null {
  if (recoveryCache.has(compositionId)) return recoveryCache.get(compositionId)!;
  let value: RecoveredDraft | null = null;
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + compositionId);
    const parsed = raw ? (JSON.parse(raw) as RecoveredDraft) : null;
    value =
      typeof parsed?.text === "string" && typeof parsed.baseRevision === "number" ? parsed : null;
  } catch {
    value = null;
  }
  recoveryCache.set(compositionId, value);
  return value;
}

function clearRecovery(compositionId: string) {
  recoveryCache.set(compositionId, null);
  recoveryListeners.forEach((l) => l());
}

const subscribeRecovery = (listener: () => void) => {
  recoveryListeners.add(listener);
  return () => recoveryListeners.delete(listener);
};

function writeRecovery(compositionId: string, value: RecoveredDraft | null) {
  try {
    if (value) window.localStorage.setItem(STORAGE_PREFIX + compositionId, JSON.stringify(value));
    else window.localStorage.removeItem(STORAGE_PREFIX + compositionId);
  } catch {
    // Storage can be unavailable (private mode, quota): recovery is best-effort.
  }
}

/**
 * Code Mode's draft, shared by the drawer (editing) and the workspace (live
 * preview, Creative Mode), so both always show the same thing.
 */
export function useCodeDraft(compositionId: string, saved: SavedVersion) {
  const [state, setState] = useState<DraftState>(() => initDraft(saved));
  const [seenRevision, setSeenRevision] = useState(saved.revision);
  const deferred = useDeferredValue(state);
  const analysis = useMemo(() => analyze(deferred), [deferred]);
  const dirty = isDirty(deferred, analysis);

  // Adopt (or queue) newer saved revisions — e.g. after a Creative Mode save.
  if (saved.revision !== seenRevision) {
    setSeenRevision(saved.revision);
    setState((s) => receiveSaved(s, saved, analyze(s)));
  }

  const [lastValid, setLastValid] = useState<Composition | null>(saved.composition);
  if (analysis.ok && analysis.composition !== lastValid) setLastValid(analysis.composition);

  // Crash/refresh recovery for unsaved code (per browser, best-effort).
  const recovery = useSyncExternalStore(
    subscribeRecovery,
    () => readRecovery(compositionId),
    () => null,
  );
  useEffect(() => {
    if (recovery) return; // don't overwrite something the user hasn't decided on
    const timer = setTimeout(() => {
      writeRecovery(
        compositionId,
        dirty
          ? {
              baseRevision: deferred.baseRevision,
              scopeKey:
                deferred.scope.kind === "scene" ? `scene:${deferred.scope.sceneId}` : "composition",
              text: deferred.text,
              savedAt: Date.now(),
            }
          : null,
      );
    }, 600);
    return () => clearTimeout(timer);
  }, [compositionId, deferred, dirty, recovery]);

  const now = () => analyze(state);

  return {
    state,
    analysis,
    dirty,
    lastValid,
    /** Analysis of the live (not deferred) draft — use for saving and requests. */
    current: now,
    /** What the preview should show. */
    preview: analysis.ok ? analysis.composition : lastValid,
    recovery,
    setText: useCallback((text: string) => setState((s) => setText(s, text)), []),
    setScope(scope: Scope) {
      const result = switchScope(state, now(), scope);
      if (result.ok) setState(result.state);
      return result;
    },
    merge(prefer: "theirs" | "mine" = "theirs"): MergeOutcome {
      const result = mergeIncoming(state, now(), prefer);
      if (result.ok) setState(result.state);
      return result;
    },
    keepMine() {
      setState((s) => keepMine(s, analyze(s)));
    },
    discard() {
      setState((s) => discardDraft(s));
      writeRecovery(compositionId, null);
    },
    revertToValid() {
      if (lastValid) setState((s) => revertToValid(s, lastValid));
    },
    apply(proposal: {
      composition: Composition;
      requestedFrom: Composition;
      source: ChangeOrigin;
      summary: string;
    }): MergeOutcome {
      const result = applyProposal(state, now(), proposal);
      if (result.ok) setState(result.state);
      return result;
    },
    markSaved(revision: number, savedComposition: Composition) {
      setState((s) => markSaved(s, savedComposition, revision));
      writeRecovery(compositionId, null);
    },
    restoreRecovery() {
      if (!recovery) return;
      const scope = parseScopeKey(recovery.scopeKey);
      setState((s) => ({ ...s, scope, scopeBase: s.base, text: recovery.text, origin: null }));
      clearRecovery(compositionId);
    },
    dismissRecovery() {
      writeRecovery(compositionId, null);
      clearRecovery(compositionId);
    },
    /** A save was rejected: hold the newer revision for merging. */
    queueIncoming(latest: SavedVersion) {
      setState((s) => (latest.revision > s.baseRevision ? { ...s, incoming: latest } : s));
    },
    dismissConflicts() {
      setState((s) => ({ ...s, conflicts: [] }));
    },
  };
}

export type CodeDraft = ReturnType<typeof useCodeDraft>;
