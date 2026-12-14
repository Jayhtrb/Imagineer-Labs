"use client";

import { FPS_PRESETS, RESOLUTION_PRESETS } from "@imagineer/video-core";
import { Clapperboard, FileVideo, Plus, Sparkles } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { createCompositionAction, type VideoActionState } from "../actions";

const TEMPLATES = [
  {
    id: "demo",
    title: "“Made in code” demo",
    body: "Five scenes with every layer type, transitions, music and subtitles.",
    icon: Sparkles,
  },
  { id: "blank", title: "Blank", body: "A single title scene to build on.", icon: FileVideo },
] as const;

export function NewCompositionButton({
  projectId,
  label = "New composition",
}: {
  projectId: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        {label}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New composition"
        description="Start from a template. Everything stays editable as code."
        className="max-w-xl"
      >
        {open && <NewCompositionForm projectId={projectId} onCancel={() => setOpen(false)} />}
      </Modal>
    </>
  );
}

function NewCompositionForm({ projectId, onCancel }: { projectId: string; onCancel: () => void }) {
  const [state, action, pending] = useActionState<VideoActionState, FormData>(
    createCompositionAction,
    {},
  );
  const [template, setTemplate] = useState<(typeof TEMPLATES)[number]["id"]>("demo");
  const [preset, setPreset] = useState<string>("720p");
  const resolution = RESOLUTION_PRESETS.find((p) => p.id === preset) ?? RESOLUTION_PRESETS[1];

  return (
    <form action={action} className="flex flex-col gap-5">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="width" value={resolution.width} />
      <input type="hidden" name="height" value={resolution.height} />

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-foreground/80">Template</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {TEMPLATES.map((t) => (
            <label
              key={t.id}
              className={cn(
                "flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring",
                template === t.id
                  ? "border-orange-500/60 bg-orange-500/8"
                  : "border-border bg-surface-raised hover:border-border-strong",
              )}
            >
              <input
                type="radio"
                name="template"
                value={t.id}
                checked={template === t.id}
                onChange={() => setTemplate(t.id)}
                className="sr-only"
              />
              <t.icon
                className={cn(
                  "mt-0.5 h-5 w-5 shrink-0",
                  template === t.id ? "text-orange-600" : "text-subtle",
                )}
                aria-hidden="true"
              />
              <span>
                <span className="block text-sm font-medium text-foreground">{t.title}</span>
                <span className="mt-0.5 block text-xs text-muted">{t.body}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="composition-name">Name</Label>
        <Input
          id="composition-name"
          name="name"
          required
          maxLength={120}
          defaultValue={template === "demo" ? "Made in code" : "Untitled composition"}
          key={template}
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="composition-resolution">Resolution</Label>
          <Select
            id="composition-resolution"
            value={preset}
            onChange={(e) => setPreset(e.target.value)}
          >
            {RESOLUTION_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label} ({p.width}×{p.height})
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="composition-fps">Frame rate</Label>
          <Select id="composition-fps" name="fps" defaultValue="30">
            {FPS_PRESETS.map((fps) => (
              <option key={fps} value={fps}>
                {fps} fps
              </option>
            ))}
          </Select>
        </div>
      </div>

      <FormFeedback state={state} />
      <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          <Clapperboard className="h-4 w-4" aria-hidden="true" />
          {pending ? "Creating…" : "Create composition"}
        </Button>
      </div>
    </form>
  );
}
