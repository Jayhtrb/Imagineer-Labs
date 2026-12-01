"use client";

import {
  BACKGROUNDS,
  EMPHASES,
  ENTRANCES,
  LAYOUTS,
  SCENE_PURPOSES,
  TRANSITION_TYPES,
  type StoryboardScene,
} from "@imagineer/director";
import { EMOTIONS } from "@imagineer/voice";
import { Mic, Pencil, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { OpForm, type SessionRef } from "./op-form";

const opts = (values: readonly string[]) =>
  values.map((v) => (
    <option key={v} value={v}>
      {v.replace("_", " ")}
    </option>
  ));

export function SceneCard({
  session,
  scene,
  index,
  thumbnail,
  speakers,
  canEdit,
  extendedBy,
}: {
  session: SessionRef;
  scene: StoryboardScene;
  index: number;
  thumbnail: ReactNode;
  speakers: string[];
  canEdit: boolean;
  extendedBy?: number;
}) {
  const [panel, setPanel] = useState<"none" | "scene" | "narration">("none");
  const [editing, setEditing] = useState(false);
  const close = () => setPanel("none");

  return (
    <li
      className="overflow-hidden rounded-lg border border-border bg-surface-raised"
      aria-label={`Scene ${index + 1}: ${scene.title}`}
    >
      <div className="grid gap-0 sm:grid-cols-[minmax(0,220px)_1fr]">
        <div className="border-b border-border bg-black sm:border-r sm:border-b-0">{thumbnail}</div>
        <div className="flex min-w-0 flex-col gap-2 p-4">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-semibold text-foreground">
              {index + 1}. {scene.title}
            </span>
            <Badge tone="purple">{scene.purpose}</Badge>
            <span className="text-subtle tabular-nums">{scene.durationSeconds}s</span>
            {extendedBy ? <span className="text-warning">+{extendedBy}s for narration</span> : null}
            <span className="text-subtle">
              · {scene.visual.layout} · {scene.animation.entrance}
              {index > 0 ? ` · ${scene.transition.type}` : ""}
            </span>
          </div>
          <p className="font-medium text-foreground">{scene.visual.headline}</p>
          {scene.visual.subtext && <p className="text-sm text-muted">{scene.visual.subtext}</p>}
          {scene.visual.items && (
            <p className="text-xs text-muted">• {scene.visual.items.join(" • ")}</p>
          )}
          {scene.narration ? (
            <p className="rounded-md bg-graphite-950/60 px-3 py-2 text-sm text-graphite-100">
              <span className="text-xs font-medium text-orange-300">
                {scene.narration.speaker} · {scene.narration.emotion} · {scene.narration.pace}×
              </span>
              <br />
              {scene.narration.text}
            </p>
          ) : (
            <p className="text-xs text-subtle">No narration.</p>
          )}
          {scene.directorNotes && (
            <p className="text-xs text-subtle italic">{scene.directorNotes}</p>
          )}
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setPanel(panel === "scene" ? "none" : "scene")}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Regenerate scene
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setPanel(panel === "narration" ? "none" : "narration")}
              >
                <Mic className="h-3.5 w-3.5" aria-hidden="true" /> Rewrite narration
              </Button>
            </div>
          )}
          {panel === "scene" && (
            <OpForm
              session={session}
              op="regenerate_scene"
              fields={{ sceneId: scene.id }}
              label="Regenerate this scene"
              pendingLabel="Directing…"
              onDone={close}
            >
              <Input
                name="instruction"
                maxLength={300}
                placeholder="Optional direction, e.g. “shorter, lead with a stat”"
                aria-label="Scene instruction"
              />
            </OpForm>
          )}
          {panel === "narration" && (
            <OpForm
              session={session}
              op="regenerate_narration"
              fields={{ sceneId: scene.id }}
              label="Rewrite narration"
              pendingLabel="Writing…"
              onDone={close}
            >
              <Input
                name="instruction"
                maxLength={300}
                placeholder="Optional, e.g. “more energetic, read by the Expert”"
                aria-label="Narration instruction"
              />
            </OpForm>
          )}
        </div>
      </div>
      <Modal
        open={editing}
        onClose={() => setEditing(false)}
        title={`Edit scene ${index + 1}`}
        description="Creative Mode: every field is editable. Saving creates a new version."
        className="max-w-2xl"
      >
        {editing && (
          <SceneEditor
            session={session}
            scene={scene}
            speakers={speakers}
            onDone={() => setEditing(false)}
          />
        )}
      </Modal>
    </li>
  );
}

function SceneEditor({
  session,
  scene,
  speakers,
  onDone,
}: {
  session: SessionRef;
  scene: StoryboardScene;
  speakers: string[];
  onDone: () => void;
}) {
  const v = scene.visual;
  const n = scene.narration;
  return (
    <OpForm
      session={session}
      op="update_scene"
      fields={{ sceneId: scene.id }}
      label="Save scene"
      variant="primary"
      size="md"
      onDone={onDone}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Title" htmlFor="sc-title">
          <Input id="sc-title" name="title" defaultValue={scene.title} maxLength={60} required />
        </Field>
        <Field label="Purpose" htmlFor="sc-purpose">
          <Select id="sc-purpose" name="purpose" defaultValue={scene.purpose}>
            {opts(SCENE_PURPOSES)}
          </Select>
        </Field>
        <Field label="Duration (s)" htmlFor="sc-duration">
          <Input
            id="sc-duration"
            name="durationSeconds"
            type="number"
            min={1}
            max={60}
            step={0.1}
            defaultValue={scene.durationSeconds}
          />
        </Field>
      </div>
      <Field label="Headline" htmlFor="sc-headline">
        <Input
          id="sc-headline"
          name="headline"
          defaultValue={v.headline}
          maxLength={120}
          required
        />
      </Field>
      <Field label="Subtext" htmlFor="sc-subtext">
        <Input id="sc-subtext" name="subtext" defaultValue={v.subtext} maxLength={200} />
      </Field>
      <Field label="List items (one per line, for bullets / steps / CTA button)" htmlFor="sc-items">
        <textarea
          id="sc-items"
          name="items"
          rows={3}
          defaultValue={v.items?.join("\n")}
          className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm"
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Stat value" htmlFor="sc-stat">
          <Input
            id="sc-stat"
            name="statValue"
            defaultValue={v.stat?.value}
            maxLength={12}
            placeholder="73%"
          />
        </Field>
        <Field label="Stat label" htmlFor="sc-stat-label">
          <Input id="sc-stat-label" name="statLabel" defaultValue={v.stat?.label} maxLength={60} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Layout" htmlFor="sc-layout">
          <Select id="sc-layout" name="layout" defaultValue={v.layout}>
            {opts(LAYOUTS)}
          </Select>
        </Field>
        <Field label="Background" htmlFor="sc-bg">
          <Select id="sc-bg" name="background" defaultValue={v.background}>
            {opts(BACKGROUNDS)}
          </Select>
        </Field>
        <Field label="Entrance" htmlFor="sc-entrance">
          <Select id="sc-entrance" name="entrance" defaultValue={scene.animation.entrance}>
            {opts(ENTRANCES)}
          </Select>
        </Field>
        <Field label="Emphasis" htmlFor="sc-emphasis">
          <Select id="sc-emphasis" name="emphasis" defaultValue={scene.animation.emphasis}>
            {opts(EMPHASES)}
          </Select>
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Transition in" htmlFor="sc-transition">
          <Select id="sc-transition" name="transition" defaultValue={scene.transition.type}>
            {opts(TRANSITION_TYPES)}
          </Select>
        </Field>
        <Field label="Direction" htmlFor="sc-direction">
          <Select id="sc-direction" name="direction" defaultValue={scene.transition.direction}>
            {opts(["left", "right", "up", "down"])}
          </Select>
        </Field>
        <Field label="Transition (s)" htmlFor="sc-tsec">
          <Input
            id="sc-tsec"
            name="transitionSeconds"
            type="number"
            min={0}
            max={1.5}
            step={0.1}
            defaultValue={scene.transition.durationSeconds}
          />
        </Field>
      </div>
      <fieldset className="flex flex-col gap-3 rounded-md border border-border p-3">
        <legend className="px-1 text-xs text-subtle">Narration (leave empty for none)</legend>
        <textarea
          name="narrationText"
          aria-label="Narration text"
          rows={3}
          maxLength={800}
          defaultValue={n?.text}
          className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm"
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Speaker" htmlFor="sc-speaker">
            <Input
              id="sc-speaker"
              name="speaker"
              list="director-speakers"
              defaultValue={n?.speaker ?? speakers[0] ?? "Narrator"}
              maxLength={40}
            />
            <datalist id="director-speakers">
              {speakers.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </Field>
          <Field label="Emotion" htmlFor="sc-emotion">
            <Select id="sc-emotion" name="emotion" defaultValue={n?.emotion ?? "neutral"}>
              {opts(EMOTIONS)}
            </Select>
          </Field>
          <Field label="Pace" htmlFor="sc-pace">
            <Input
              id="sc-pace"
              name="pace"
              type="number"
              min={0.7}
              max={1.3}
              step={0.05}
              defaultValue={n?.pace ?? 1}
            />
          </Field>
        </div>
      </fieldset>
      <Field label="Director notes" htmlFor="sc-notes">
        <Input
          id="sc-notes"
          name="directorNotes"
          defaultValue={scene.directorNotes}
          maxLength={300}
        />
      </Field>
    </OpForm>
  );
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}
