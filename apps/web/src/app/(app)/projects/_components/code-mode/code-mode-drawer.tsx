"use client";

import {
  formatJson,
  parseUntrustedJson,
  scopeKey,
  scopeLabel,
  validateUntrustedComposition,
  type Diagnostic,
  type Scope,
} from "@imagineer/code-mode";
import { parseComposition, type Composition } from "@imagineer/video-core";
import { Player } from "@imagineer/video-react/player";
import {
  AlertTriangle,
  Braces,
  CircleAlert,
  CircleCheck,
  FileCode2,
  GitCompare,
  History,
  Maximize2,
  Minimize2,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { CheckpointSummary } from "@/lib/video/service";
import {
  proposeCodeChangeAction,
  restoreCheckpointAction,
  saveCodeAction,
} from "../../code-actions";
import { isDirty, saveLabel, type SavedVersion } from "./draft-state";
import { HistoryPanel, sourceLabel } from "./history-panel";
import type { EditorApi } from "./monaco";
import { ReviewPanel, type ReviewItem } from "./review-panel";
import { ScriptPanel } from "./script-panel";
import type { CodeDraft } from "./use-code-draft";

const CodeEditor = dynamic(() => import("./monaco").then((m) => m.CodeEditor), {
  ssr: false,
  loading: () => <p className="p-4 text-xs text-subtle">Loading editor…</p>,
});

type Tab = "editor" | "script" | "history";
type Notice = { tone: "ok" | "error"; text: string; details?: string[] } | null;

function parseSaved(latest: {
  revision: number;
  specText: string;
  lastChangeSource: string;
  lastChangeSummary: string | null;
}): SavedVersion {
  let composition: Composition | null = null;
  try {
    const result = parseComposition(JSON.parse(latest.specText));
    composition = result.success ? result.composition : null;
  } catch {
    composition = null;
  }
  return { ...latest, composition };
}

export function CodeModeDrawer({
  compositionId,
  draft,
  saved,
  canEdit,
  expanded,
  onExpandedChange,
  onClose,
  assetUrls,
}: {
  compositionId: string;
  draft: CodeDraft;
  saved: SavedVersion;
  canEdit: boolean;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onClose: () => void;
  assetUrls?: Record<string, string>;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("editor");
  const [review, setReview] = useState<ReviewItem | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [instruction, setInstruction] = useState("");
  const apiRef = useRef<EditorApi | null>(null);
  const { state, analysis, dirty, preview } = draft;
  const errors = analysis.diagnostics.filter((d) => d.severity === "error");
  const warnings = analysis.diagnostics.filter((d) => d.severity === "warning");
  const outline = analysis.ok ? analysis.composition : (draft.lastValid ?? state.base);

  // Escape closes the review first, then the drawer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (review) setReview(null);
      else if (expanded) onExpandedChange(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [review, expanded, onExpandedChange]);

  const save = async () => {
    // Analyse the live draft: the deferred one can lag a keystroke behind.
    const live = draft.current();
    if (!canEdit || !live.ok || !isDirty(state, live) || saving) return;
    setSaving(true);
    setNotice(null);
    const label = saveLabel(state);
    const result = await saveCodeAction({
      compositionId,
      spec: JSON.stringify(live.composition),
      expectedRevision: state.baseRevision,
      source: label.source,
      summary: label.summary,
    });
    setSaving(false);
    if (result.ok) {
      draft.markSaved(result.revision, live.composition);
      setNotice({ tone: "ok", text: `Saved as revision ${result.revision}.` });
      router.refresh();
      return;
    }
    if (result.conflict && result.latest) {
      draft.queueIncoming(parseSaved(result.latest));
      setNotice({
        tone: "error",
        text: "Not saved: someone saved a newer revision. Merge your changes below, then save again.",
      });
      return;
    }
    setNotice({ tone: "error", text: result.error, details: result.details });
  };

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    const live = draft.current();
    if (!live.ok || !instruction.trim() || asking) return;
    const requestedFrom = live.composition;
    setAsking(true);
    setNotice(null);
    const result = await proposeCodeChangeAction({
      compositionId,
      draftJson: JSON.stringify(requestedFrom),
      scopeKey: scopeKey(state.scope),
      instruction,
    });
    setAsking(false);
    if (!result.ok) {
      setNotice({ tone: "error", text: result.error, details: result.details });
      return;
    }
    const p = result.proposal;
    if (p.operations === 0) {
      setNotice({ tone: "error", text: p.summary });
      return;
    }
    // Even our own server's answer is re-validated before it can touch the draft.
    const parsed = parseUntrustedJson(p.compositionJson);
    const valid = parsed.ok ? validateUntrustedComposition(parsed.value) : null;
    if (!valid?.ok) {
      setNotice({ tone: "error", text: "The proposal didn't validate and was discarded." });
      return;
    }
    const summary = p.instruction.slice(0, 200);
    setReview({
      kind: "ai",
      title: "Review AI change",
      summary: p.summary,
      beforeLabel: "Your draft",
      afterLabel: "Proposed",
      beforeText: p.beforeText,
      afterText: p.afterText,
      changes: p.changes,
      warnings: p.warnings,
      meta: (
        <>
          {p.llm}
          {p.fallbacks.length > 0 &&
            ` (after ${p.fallbacks.map((f) => f.llm).join(", ")} failed)`}{" "}
          · {p.operations} edit{p.operations === 1 ? "" : "s"} · not applied yet
        </>
      ),
      action: {
        label: "Apply to draft",
        run: () => applyToDraft(valid.composition, requestedFrom, "ai_assistant", summary),
      },
    });
  };

  const applyToDraft = (
    composition: Composition,
    requestedFrom: Composition,
    source: "ai_assistant" | "script",
    summary: string,
  ) => {
    const result = draft.apply({ composition, requestedFrom, source, summary });
    if (!result.ok) {
      setNotice({ tone: "error", text: result.error, details: result.details });
      return;
    }
    setReview(null);
    setTab("editor");
    setNotice({
      tone: "ok",
      text:
        result.conflicts.length > 0
          ? `Applied to your draft. Your newer edits were kept where they overlapped (${result.conflicts.length}). Review, then save.`
          : "Applied to your draft — review it in the editor and preview, then save (or undo with ⌘/Ctrl+Z).",
    });
  };

  const restore = async (cp: CheckpointSummary) => {
    if (
      dirty &&
      !window.confirm(
        "You have unsaved code changes. Restore anyway? You'll be asked to merge them afterwards.",
      )
    )
      return;
    const result = await restoreCheckpointAction({
      compositionId,
      checkpointId: cp.id,
      expectedRevision: saved.revision,
    });
    if (result.ok) {
      setReview(null);
      setNotice({
        tone: "ok",
        text: `Restored revision ${cp.revision} as revision ${result.revision}.`,
      });
      router.refresh();
    } else {
      setNotice({ tone: "error", text: result.error });
      if (result.conflict) router.refresh();
    }
  };

  const changeScope = (key: string) => {
    const scope: Scope = key.startsWith("scene:")
      ? { kind: "scene", sceneId: key.slice(6) }
      : { kind: "composition" };
    const result = draft.setScope(scope);
    if (!result.ok) setNotice({ tone: "error", text: result.error });
  };

  const reviewMyChanges = () => {
    if (!analysis.ok) return;
    setReview({
      kind: "changes",
      title: "Your unsaved changes",
      beforeLabel: `Saved (r${state.baseRevision})`,
      afterLabel: "Your draft",
      beforeText: state.base ? formatJson(state.base) : state.baseText,
      afterText: formatJson(analysis.composition),
    });
  };

  const incoming = state.incoming;
  const modelPath =
    state.scope.kind === "scene"
      ? `file:///${compositionId}/${state.scope.sceneId}.scene.json`
      : `file:///${compositionId}.composition.json`;

  const editor = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-[12rem] flex-1" data-testid="code-editor">
        <CodeEditor
          path={modelPath}
          language="json"
          value={state.text}
          onChange={draft.setText}
          diagnostics={analysis.diagnostics}
          readOnly={!canEdit}
          onSave={() => void save()}
          onReady={(api) => (apiRef.current = api)}
          ariaLabel="Composition code"
        />
      </div>
      {analysis.diagnostics.length > 0 && (
        <ul
          aria-label="Problems"
          className="max-h-32 shrink-0 overflow-y-auto border-t border-border py-1 font-mono text-xs"
        >
          {analysis.diagnostics.slice(0, 50).map((d: Diagnostic, i) => (
            <li key={i}>
              <button
                type="button"
                onClick={() => apiRef.current?.reveal(d.start)}
                className="flex w-full items-start gap-2 px-4 py-0.5 text-left hover:bg-surface-raised"
              >
                {d.severity === "error" ? (
                  <CircleAlert className="mt-0.5 h-3 w-3 shrink-0 text-danger" aria-label="Error" />
                ) : (
                  <AlertTriangle
                    className="mt-0.5 h-3 w-3 shrink-0 text-warning"
                    aria-label="Warning"
                  />
                )}
                <span className="text-subtle">{d.path || "(root)"}</span>
                <span className={d.severity === "error" ? "text-danger" : "text-warning"}>
                  {d.message}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form
          onSubmit={ask}
          className="flex shrink-0 gap-2 border-t border-border px-4 py-2"
          aria-label="AI assistant"
        >
          <Sparkles className="mt-2 h-4 w-4 shrink-0 text-purple-300" aria-hidden="true" />
          <label htmlFor="code-assistant" className="sr-only">
            Describe a change
          </label>
          <input
            id="code-assistant"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            maxLength={1000}
            placeholder={`Describe a change to ${state.scope.kind === "scene" ? "this scene" : "the composition"} — e.g. “make the title bounce in”`}
            className="h-8 min-w-0 flex-1 rounded-md border border-border-strong bg-graphite-950 px-2 text-sm focus:border-purple-500/60 focus:outline-none"
          />
          <Button
            type="submit"
            size="sm"
            variant="accent"
            disabled={asking || !analysis.ok || !instruction.trim()}
          >
            <Wand2 className="h-4 w-4" aria-hidden="true" />
            {asking ? "Thinking…" : "Propose"}
          </Button>
        </form>
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-3">
        {canEdit && (
          <Button size="sm" onClick={() => void save()} disabled={saving || !dirty || !analysis.ok}>
            {saving ? "Saving…" : "Save revision"}
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          onClick={reviewMyChanges}
          disabled={!dirty || !analysis.ok}
        >
          <GitCompare className="h-4 w-4" aria-hidden="true" /> Review changes
        </Button>
        <Button size="sm" variant="ghost" onClick={() => apiRef.current?.format()}>
          Format
        </Button>
        <Button size="sm" variant="ghost" onClick={draft.discard} disabled={!dirty && !incoming}>
          Discard
        </Button>
        <span className="ml-auto text-xs text-subtle">
          Based on r{state.baseRevision}
          {dirty ? " · unsaved changes" : ""} · ⌘/Ctrl+S
        </span>
      </div>
    </div>
  );

  return (
    <aside
      aria-label="Code Mode"
      data-expanded={expanded || undefined}
      className={cn(
        "fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-border bg-surface shadow-2xl",
        expanded ? "lg:left-0" : "sm:w-[min(46rem,60vw)]",
      )}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <Braces className="h-4 w-4 text-orange-400" aria-hidden="true" />
        <h2 className="text-sm font-semibold">Code Mode</h2>
        <Select
          aria-label="Editing scope"
          value={scopeKey(state.scope)}
          onChange={(e) => changeScope(e.target.value)}
          className="h-8 w-auto max-w-52 text-xs"
        >
          <option value="composition">Whole composition</option>
          {outline?.scenes.map((s) => (
            <option key={s.id} value={`scene:${s.id}`}>
              {scopeLabel({ kind: "scene", sceneId: s.id }, outline)}
            </option>
          ))}
        </Select>
        <span
          role="status"
          aria-label="Validation"
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
            analysis.ok
              ? "border-success/30 bg-success/10 text-success"
              : "border-danger/30 bg-danger/10 text-danger",
          )}
        >
          {analysis.ok ? (
            <CircleCheck className="h-3 w-3" aria-hidden="true" />
          ) : (
            <CircleAlert className="h-3 w-3" aria-hidden="true" />
          )}
          {analysis.ok
            ? `Valid${warnings.length ? ` · ${warnings.length} warning${warnings.length === 1 ? "" : "s"}` : ""}`
            : `${errors.length} error${errors.length === 1 ? "" : "s"}`}
        </span>
        <span className="ml-auto flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onExpandedChange(!expanded)}
            aria-label={expanded ? "Collapse Code Mode" : "Expand Code Mode"}
            className="hidden sm:inline-flex"
          >
            {expanded ? (
              <Minimize2 className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close Code Mode">
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </span>
      </header>

      {draft.recovery && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 border-b border-purple-500/30 bg-purple-500/10 px-4 py-2 text-xs text-purple-200"
        >
          Unsaved Code Mode changes from {new Date(draft.recovery.savedAt).toLocaleString()} (based
          on r{draft.recovery.baseRevision}) were found in this browser.
          {draft.recovery.baseRevision !== saved.revision &&
            " The composition has changed since — review before saving."}
          <span className="ml-auto flex gap-1">
            <Button size="sm" variant="secondary" onClick={draft.restoreRecovery}>
              Restore
            </Button>
            <Button size="sm" variant="ghost" onClick={draft.dismissRecovery}>
              Dismiss
            </Button>
          </span>
        </div>
      )}

      {incoming && (
        <div
          role="alert"
          className="border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning"
        >
          <p>
            Revision r{incoming.revision} was saved ({sourceLabel(incoming.lastChangeSource)}
            {incoming.lastChangeSummary ? `: ${incoming.lastChangeSummary}` : ""}) while you were
            editing. Your changes are based on r{state.baseRevision} and haven&apos;t been saved.
          </p>
          <div className="mt-2 flex flex-wrap gap-1">
            <Button
              size="sm"
              onClick={() => {
                const r = draft.merge();
                setNotice(
                  r.ok
                    ? {
                        tone: "ok",
                        text: r.conflicts.length
                          ? `Merged onto r${incoming.revision}. ${r.conflicts.length} value(s) were changed on both sides; the saved value was kept.`
                          : `Merged your changes onto r${incoming.revision}. Review, then save.`,
                      }
                    : { tone: "error", text: r.error, details: r.details },
                );
              }}
              disabled={!analysis.ok}
            >
              Merge my changes
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                setReview({
                  kind: "incoming",
                  title: `Your draft vs r${incoming.revision}`,
                  beforeLabel: `Latest saved (r${incoming.revision})`,
                  afterLabel: "Your draft",
                  beforeText: incoming.composition
                    ? formatJson(incoming.composition)
                    : incoming.specText,
                  afterText: analysis.ok ? formatJson(analysis.composition) : state.text,
                })
              }
            >
              Compare
            </Button>
            <Button size="sm" variant="ghost" onClick={draft.keepMine} disabled={!analysis.ok}>
              Keep mine (overwrite on save)
            </Button>
            <Button size="sm" variant="ghost" onClick={draft.discard}>
              Discard mine
            </Button>
          </div>
        </div>
      )}

      {state.conflicts.length > 0 && (
        <div
          role="status"
          className="border-b border-border bg-surface-raised px-4 py-2 text-xs text-muted"
        >
          <p>Changed on both sides (kept the saved value):</p>
          <ul className="mt-1 font-mono">
            {state.conflicts.slice(0, 6).map((c, i) => (
              <li key={i}>{c.path}</li>
            ))}
          </ul>
          <Button size="sm" variant="ghost" onClick={draft.dismissConflicts}>
            OK
          </Button>
        </div>
      )}

      {!analysis.ok && draft.lastValid && (
        <div className="flex flex-wrap items-center gap-2 border-b border-danger/30 bg-danger/5 px-4 py-2 text-xs text-danger">
          The preview shows your last valid version until these errors are fixed.
          <span className="ml-auto flex gap-1">
            <Button size="sm" variant="secondary" onClick={draft.revertToValid}>
              Revert to last valid
            </Button>
          </span>
        </div>
      )}

      {notice && (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          className={cn(
            "border-b px-4 py-2 text-xs",
            notice.tone === "error"
              ? "border-danger/30 bg-danger/10 text-danger"
              : "border-success/30 bg-success/10 text-success",
          )}
        >
          <p>{notice.text}</p>
          {notice.details && (
            <ul className="mt-1 list-disc pl-5 font-mono">
              {notice.details.slice(0, 6).map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div
        className={cn(
          "flex min-h-0 flex-1",
          expanded && "lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]",
        )}
      >
        {expanded && (
          <div className="hidden min-w-0 flex-col gap-2 overflow-y-auto border-r border-border p-4 lg:flex">
            {preview ? (
              <Player
                composition={preview}
                assetUrls={assetUrls}
                key={`${preview.width}x${preview.height}@${preview.fps}`}
              />
            ) : (
              <p className="text-sm text-danger">No valid version to preview yet.</p>
            )}
            {!analysis.ok && (
              <p className="text-xs text-warning">Showing the last valid version.</p>
            )}
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {review ? (
            <ReviewPanel item={review} onClose={() => setReview(null)} />
          ) : (
            <>
              <div
                role="tablist"
                aria-label="Code Mode tools"
                className="flex gap-1 border-b border-border px-2 pt-1"
              >
                {(
                  [
                    ["editor", "Editor", FileCode2],
                    ["script", "Script", Wand2],
                    ["history", "History", History],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={tab === id}
                    onClick={() => setTab(id)}
                    className={cn(
                      "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium",
                      tab === id
                        ? "border-orange-500 text-foreground"
                        : "border-transparent text-muted hover:text-foreground",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" /> {label}
                  </button>
                ))}
              </div>
              {tab === "editor" && editor}
              {tab === "script" && (
                <ScriptPanel
                  compositionId={compositionId}
                  draft={analysis.ok ? analysis.composition : null}
                  canEdit={canEdit}
                  onProposal={(item, apply) =>
                    setReview({
                      ...item,
                      action: {
                        label: "Apply to draft",
                        run: () =>
                          applyToDraft(
                            apply.composition,
                            apply.requestedFrom,
                            "script",
                            "Ran a transform script",
                          ),
                      },
                    })
                  }
                />
              )}
              {tab === "history" && (
                <HistoryPanel
                  compositionId={compositionId}
                  saved={saved}
                  canEdit={canEdit}
                  onRestore={(cp) => void restore(cp)}
                  onCompare={(cp, text) =>
                    setReview({
                      kind: "checkpoint",
                      title: `Revision r${cp.revision} vs current (r${saved.revision})`,
                      summary: cp.summary ?? undefined,
                      beforeLabel: `r${cp.revision}`,
                      afterLabel: `Current (r${saved.revision})`,
                      beforeText: text,
                      afterText: saved.composition ? formatJson(saved.composition) : saved.specText,
                      action: canEdit
                        ? { label: `Restore r${cp.revision}`, run: () => restore(cp) }
                        : undefined,
                    })
                  }
                />
              )}
            </>
          )}
        </div>
      </div>
    </aside>
  );
}
