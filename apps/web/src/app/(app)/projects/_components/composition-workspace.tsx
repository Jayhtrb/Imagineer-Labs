"use client";

import {
  FPS_PRESETS,
  getCompositionDuration,
  parseComposition,
  RESOLUTION_PRESETS,
  type Composition,
  type ParseResult,
} from "@imagineer/video-core";
import { Player } from "@imagineer/video-react/player";
import { Braces, CircleCheck, CircleAlert, SlidersHorizontal } from "lucide-react";
import {
  useActionState,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { saveSettingsAction, saveSpecAction, type VideoActionState } from "../actions";

interface WorkspaceProps {
  compositionId: string;
  /** Stored revision; saves send it back so stale edits are rejected. */
  revision: number;
  composition: Composition | null;
  /** Pretty-printed stored spec. */
  specText: string;
  canEdit: boolean;
  /** Signed URLs for stored voice takes (asset id → URL). */
  assetUrls?: Record<string, string>;
}

function parseDraft(text: string): ParseResult | { success: false; json: string } {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (e) {
    return { success: false, json: (e as Error).message };
  }
  return parseComposition(input);
}

export function CompositionWorkspace({
  compositionId,
  revision,
  composition,
  specText,
  canEdit,
  assetUrls,
}: WorkspaceProps) {
  const [tab, setTab] = useState<"settings" | "code">(composition ? "settings" : "code");
  const [draft, setDraft] = useState(specText);
  // When a save (or another editor) changes the stored spec, adopt it — without
  // remounting, so the active tab and scroll position are kept.
  const [syncedSpec, setSyncedSpec] = useState(specText);
  if (specText !== syncedSpec) {
    setSyncedSpec(specText);
    setDraft(specText);
  }
  const deferredDraft = useDeferredValue(draft);
  const draftResult = useMemo(() => parseDraft(deferredDraft), [deferredDraft]);
  const dirty = draft !== specText;
  const preview = draftResult.success ? draftResult.composition : composition;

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
          This composition has errors. Fix them in the code editor to see a preview.
        </div>
      )}
      {dirty && draftResult.success && (
        <p className="-mt-2 text-xs text-warning">Previewing unsaved code changes.</p>
      )}

      <div className="rounded-lg border border-border bg-surface shadow-card">
        <div
          role="tablist"
          aria-label="Composition editor"
          className="flex gap-1 border-b border-border px-2 pt-2"
        >
          <TabButton
            active={tab === "settings"}
            onClick={() => setTab("settings")}
            disabled={!composition}
            icon={SlidersHorizontal}
          >
            Settings
          </TabButton>
          <TabButton active={tab === "code"} onClick={() => setTab("code")} icon={Braces}>
            Code{" "}
            {dirty && (
              <span
                className="ml-1 h-1.5 w-1.5 rounded-full bg-warning"
                aria-label="unsaved changes"
              />
            )}
          </TabButton>
        </div>
        <div className="p-4 sm:p-5" role="tabpanel">
          {tab === "settings" && composition ? (
            <SettingsForm
              compositionId={compositionId}
              revision={revision}
              composition={composition}
              canEdit={canEdit}
            />
          ) : (
            <CodeEditor
              compositionId={compositionId}
              revision={revision}
              draft={draft}
              setDraft={setDraft}
              savedText={specText}
              result={draftResult}
              canEdit={canEdit}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function TabButton({
  active,
  children,
  icon: Icon,
  ...props
}: { active: boolean; icon: typeof Braces } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      className={cn(
        "-mb-px flex items-center gap-1.5 rounded-t-md border-b-2 px-3 py-2 text-sm font-medium transition-colors disabled:opacity-40",
        active
          ? "border-orange-500 text-foreground"
          : "border-transparent text-muted hover:text-foreground",
      )}
      {...props}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      {children}
    </button>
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
            <h3 className="text-sm font-medium text-graphite-200">Scene durations</h3>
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
                    <span className="ml-2 text-xs text-purple-300">{scene.transitionIn.type}</span>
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

function CodeEditor({
  compositionId,
  revision,
  draft,
  setDraft,
  savedText,
  result,
  canEdit,
}: {
  compositionId: string;
  revision: number;
  draft: string;
  setDraft: (value: string) => void;
  savedText: string;
  result: ReturnType<typeof parseDraft>;
  canEdit: boolean;
}) {
  const [state, action, pending] = useActionState<VideoActionState, FormData>(saveSpecAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const lines = draft.split("\n").length;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "s") {
      event.preventDefault();
      if (canEdit && result.success) formRef.current?.requestSubmit();
    }
  };

  const format = () => {
    try {
      setDraft(JSON.stringify(JSON.parse(draft), null, 2));
    } catch {
      // keep as is; the error is already shown
    }
  };

  return (
    <form ref={formRef} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="compositionId" value={compositionId} />
      <input type="hidden" name="expectedRevision" value={revision} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-subtle">
          Compositions are declarative JSON (schema v1) — data, not executable code. Edits preview
          instantly.
        </p>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
            result.success
              ? "border-success/30 bg-success/10 text-success"
              : "border-danger/30 bg-danger/10 text-danger",
          )}
          role="status"
        >
          {result.success ? (
            <CircleCheck className="h-3 w-3" aria-hidden="true" />
          ) : (
            <CircleAlert className="h-3 w-3" aria-hidden="true" />
          )}
          {result.success
            ? `Valid · ${getCompositionDuration(result.composition)} frames`
            : "json" in result
              ? "Invalid JSON"
              : `${result.errors.length} error${result.errors.length === 1 ? "" : "s"}`}
        </span>
      </div>
      <label htmlFor="spec-editor" className="sr-only">
        Composition JSON
      </label>
      <textarea
        id="spec-editor"
        name="spec"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        readOnly={!canEdit}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="off"
        rows={Math.min(28, Math.max(12, lines))}
        className="w-full resize-y rounded-md border border-border-strong bg-graphite-950 p-3 font-mono text-xs leading-5 text-graphite-100 focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
      />
      {!result.success && (
        <ul className="max-h-40 space-y-0.5 overflow-y-auto rounded-md border border-danger/30 bg-danger/5 p-3 font-mono text-xs text-danger">
          {"json" in result ? (
            <li>{result.json}</li>
          ) : (
            result.errors.slice(0, 12).map((e, i) => (
              <li key={i}>
                <span className="text-danger/70">{e.path || "(root)"}</span> {e.message}
              </li>
            ))
          )}
        </ul>
      )}
      <FormFeedback state={state} />
      <div className="flex flex-wrap gap-2">
        {canEdit && (
          <Button type="submit" disabled={pending || !result.success || draft === savedText}>
            {pending ? "Saving…" : "Save code"}
          </Button>
        )}
        <Button type="button" variant="secondary" onClick={format}>
          Format
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => setDraft(savedText)}
          disabled={draft === savedText}
        >
          Discard changes
        </Button>
        <span className="ml-auto self-center text-xs text-subtle">
          {lines} lines · ⌘/Ctrl+S to save
        </span>
      </div>
    </form>
  );
}
