"use client";

import {
  FPS_PRESETS,
  getCompositionDuration,
  RESOLUTION_PRESETS,
  type Composition,
} from "@imagineer/video-core";
import { Player } from "@imagineer/video-react/player";
import { Braces, SlidersHorizontal } from "lucide-react";
import { useActionState, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { saveSettingsAction, type VideoActionState } from "../actions";
import { CodeModeDrawer } from "./code-mode/code-mode-drawer";
import type { SavedVersion } from "./code-mode/draft-state";
import { useCodeDraft } from "./code-mode/use-code-draft";

interface WorkspaceProps {
  compositionId: string;
  /** Stored revision; saves send it back so stale edits are rejected. */
  revision: number;
  composition: Composition | null;
  /** Pretty-printed stored spec. */
  specText: string;
  lastChangeSource: string;
  lastChangeSummary: string | null;
  canEdit: boolean;
  /** Signed URLs for stored voice takes (asset id → URL). */
  assetUrls?: Record<string, string>;
}

/** Width the docked Code Mode drawer takes from the page (see page.tsx). */
const DRAWER_VAR = "--code-drawer";

export function CompositionWorkspace({
  compositionId,
  revision,
  composition,
  specText,
  lastChangeSource,
  lastChangeSummary,
  canEdit,
  assetUrls,
}: WorkspaceProps) {
  const saved: SavedVersion = useMemo(
    () => ({ revision, composition, specText, lastChangeSource, lastChangeSummary }),
    [revision, composition, specText, lastChangeSource, lastChangeSummary],
  );
  const draft = useCodeDraft(compositionId, saved);
  // A composition that no longer validates can only be repaired in code.
  const [codeOpen, setCodeOpen] = useState(!composition);
  const [expanded, setExpanded] = useState(false);
  const preview = draft.preview ?? composition;

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty(DRAWER_VAR, codeOpen && !expanded ? "min(46rem, 60vw)" : "0px");
    return () => {
      root.style.removeProperty(DRAWER_VAR);
    };
  }, [codeOpen, expanded]);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {preview ? (
        <Player
          composition={preview}
          assetUrls={assetUrls}
          key={`${preview.width}x${preview.height}@${preview.fps}`}
        />
      ) : (
        <div className="flex aspect-video items-center justify-center rounded-lg border border-danger/30 bg-danger/5 p-6 text-center text-sm text-danger">
          This composition has errors. Fix them in Code Mode to see a preview.
        </div>
      )}
      {draft.dirty && (
        <p className="-mt-2 text-xs text-warning" role="status">
          {draft.analysis.ok
            ? "Previewing unsaved Code Mode changes."
            : "Code Mode has errors — previewing the last valid version."}
        </p>
      )}

      <div className="rounded-lg border border-border bg-surface shadow-card">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <SlidersHorizontal className="h-4 w-4 text-orange-600" aria-hidden="true" />
          <h2 className="text-sm font-medium">Creative Mode</h2>
          <span className="text-xs text-subtle">r{revision}</span>
          <Button
            size="sm"
            variant={codeOpen ? "accent" : "secondary"}
            className="ml-auto"
            onClick={() => setCodeOpen((o) => !o)}
            aria-expanded={codeOpen}
            aria-controls="code-mode"
          >
            <Braces className="h-4 w-4" aria-hidden="true" />
            Code Mode
            {draft.dirty && (
              <span
                className="ml-1 h-1.5 w-1.5 rounded-full bg-warning"
                aria-label="unsaved changes"
              />
            )}
          </Button>
        </div>
        <div className="p-4 sm:p-5">
          {composition ? (
            <>
              {draft.dirty && (
                <p className="mb-4 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                  You have unsaved changes in Code Mode. Saving settings here creates a new
                  revision; Code Mode will then offer to merge your changes onto it.
                </p>
              )}
              <SettingsForm
                key={revision}
                compositionId={compositionId}
                revision={revision}
                composition={composition}
                canEdit={canEdit}
              />
            </>
          ) : (
            <p className="text-sm text-muted">
              The saved composition doesn&apos;t validate, so Creative Mode can&apos;t edit it. Fix
              it in Code Mode or restore an earlier revision from Code Mode → History.
            </p>
          )}
        </div>
      </div>

      {codeOpen && (
        <div id="code-mode">
          <CodeModeDrawer
            compositionId={compositionId}
            draft={draft}
            saved={saved}
            canEdit={canEdit}
            expanded={expanded}
            onExpandedChange={setExpanded}
            onClose={() => {
              setCodeOpen(false);
              setExpanded(false);
            }}
            assetUrls={assetUrls}
          />
        </div>
      )}
    </div>
  );
}

function SettingsForm({
  compositionId,
  revision,
  composition,
  canEdit,
}: {
  compositionId: string;
  revision: number;
  composition: Composition;
  canEdit: boolean;
}) {
  const [state, action, pending] = useActionState<VideoActionState, FormData>(
    saveSettingsAction,
    {},
  );
  const matching = RESOLUTION_PRESETS.find(
    (p) => p.width === composition.width && p.height === composition.height,
  );
  const [preset, setPreset] = useState<string>(matching?.id ?? "custom");
  const [size, setSize] = useState({ width: composition.width, height: composition.height });
  const chosen = RESOLUTION_PRESETS.find((p) => p.id === preset);
  const width = chosen?.width ?? size.width;
  const height = chosen?.height ?? size.height;
  const fpsOptions = Array.from(new Set<number>([...FPS_PRESETS, composition.fps])).sort(
    (a, b) => a - b,
  );
  const totalSeconds = getCompositionDuration(composition) / composition.fps;

  return (
    <form action={action} className="flex flex-col gap-5">
      <input type="hidden" name="compositionId" value={compositionId} />
      <input type="hidden" name="expectedRevision" value={revision} />
      <input type="hidden" name="width" value={width} />
      <input type="hidden" name="height" value={height} />
      <fieldset disabled={!canEdit} className="flex flex-col gap-5 disabled:opacity-70">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="settings-name">Name</Label>
          <Input
            id="settings-name"
            name="name"
            defaultValue={composition.name}
            maxLength={120}
            required
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor="settings-resolution">Resolution</Label>
            <Select
              id="settings-resolution"
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
            >
              {RESOLUTION_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} ({p.width}×{p.height})
                </option>
              ))}
              <option value="custom">Custom…</option>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="settings-fps">Frame rate</Label>
            <Select id="settings-fps" name="fps" defaultValue={composition.fps}>
              {fpsOptions.map((fps) => (
                <option key={fps} value={fps}>
                  {fps} fps
                </option>
              ))}
            </Select>
          </div>
        </div>

        {preset === "custom" && (
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="settings-width">Width (px)</Label>
              <Input
                id="settings-width"
                type="number"
                min={16}
                max={3840}
                step={2}
                value={size.width}
                onChange={(e) => setSize((s) => ({ ...s, width: Number(e.target.value) }))}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="settings-height">Height (px)</Label>
              <Input
                id="settings-height"
                type="number"
                min={16}
                max={2160}
                step={2}
                value={size.height}
                onChange={(e) => setSize((s) => ({ ...s, height: Number(e.target.value) }))}
              />
            </div>
          </div>
        )}
        <p className="-mt-3 text-xs text-subtle">
          Changing the resolution scales the design to fit; changing the frame rate keeps every
          timing in seconds.
        </p>

        <div>
          <div className="mb-2 flex items-baseline justify-between">
            <h3 className="text-sm font-medium text-foreground/80">Scene durations</h3>
            <span className="text-xs text-subtle">
              Total {totalSeconds.toFixed(2)} s (transitions overlap)
            </span>
          </div>
          <ul className="divide-y divide-border rounded-md border border-border">
            {composition.scenes.map((scene, i) => (
              <li key={scene.id} className="flex items-center gap-3 px-3 py-2">
                <span className="w-6 text-xs text-subtle tabular-nums">{i + 1}</span>
                <label htmlFor={`scene-${scene.id}`} className="min-w-0 flex-1 truncate text-sm">
                  {scene.name ?? scene.id}
                  {scene.transitionIn && i > 0 && (
                    <span className="ml-2 text-xs text-purple-600">{scene.transitionIn.type}</span>
                  )}
                </label>
                <Input
                  id={`scene-${scene.id}`}
                  name={`scene:${scene.id}`}
                  type="number"
                  min={0.04}
                  max={600}
                  step={0.01}
                  defaultValue={(scene.durationInFrames / composition.fps).toFixed(2)}
                  className="h-8 w-24 text-right tabular-nums"
                />
                <span className="text-xs text-subtle">s</span>
              </li>
            ))}
          </ul>
        </div>
      </fieldset>

      <FormFeedback state={state} />
      {canEdit && (
        <Button type="submit" disabled={pending} className="self-start">
          {pending ? "Saving…" : "Save settings"}
        </Button>
      )}
    </form>
  );
}
