"use client";

import {
  ASPECT_RATIOS,
  PLATFORM_IDS,
  PLATFORM_PRESETS,
  type PlatformId,
} from "@imagineer/director";
import { Sparkles } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { createSessionAction, type DirectorActionState } from "../actions";

export function NewSessionButton({ projects }: { projects: { id: string; name: string }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Sparkles className="h-4 w-4" aria-hidden="true" />
        New video idea
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New video idea"
        description="Describe the video. The Director proposes concepts, then a storyboard you can edit."
        className="max-w-2xl"
      >
        {open && <BriefForm projects={projects} onCancel={() => setOpen(false)} />}
      </Modal>
    </>
  );
}

export function BriefFields({
  defaults,
  onPlatform,
}: {
  defaults?: Partial<{
    idea: string;
    platform: PlatformId;
    aspect: string;
    durationSeconds: number;
    tone: string;
    audience: string;
    language: string;
    callToAction: string;
    brandName: string;
  }>;
  onPlatform?: (p: PlatformId) => void;
}) {
  const [platform, setPlatform] = useState<PlatformId>(defaults?.platform ?? "youtube");
  const [duration, setDuration] = useState(
    String(defaults?.durationSeconds ?? PLATFORM_PRESETS[platform].defaultSeconds),
  );
  const preset = PLATFORM_PRESETS[platform];
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="brief-idea">Idea</Label>
        <textarea
          id="brief-idea"
          name="idea"
          required
          minLength={10}
          maxLength={2000}
          rows={4}
          defaultValue={defaults?.idea}
          placeholder="A 60-second explainer showing how small teams ship faster with weekly demos…"
          className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="brief-platform">Platform</Label>
          <Select
            id="brief-platform"
            name="platform"
            value={platform}
            onChange={(e) => {
              const p = e.target.value as PlatformId;
              setPlatform(p);
              setDuration(String(PLATFORM_PRESETS[p].defaultSeconds));
              onPlatform?.(p);
            }}
          >
            {PLATFORM_IDS.map((id) => (
              <option key={id} value={id}>
                {PLATFORM_PRESETS[id].name} ({PLATFORM_PRESETS[id].aspect})
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="brief-duration">Duration (s)</Label>
          <Input
            id="brief-duration"
            name="durationSeconds"
            type="number"
            min={5}
            max={600}
            required
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="brief-aspect">Aspect ratio</Label>
          <Select id="brief-aspect" name="aspect" defaultValue={defaults?.aspect ?? ""}>
            <option value="">Platform default ({preset.aspect})</option>
            {ASPECT_RATIOS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <p className="-mt-2 text-xs text-subtle">
        {preset.name}: {preset.minSeconds}–{preset.maxSeconds}s, hook within {preset.hookSeconds}s.{" "}
        {preset.guidance}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="brief-tone">Tone</Label>
          <Input
            id="brief-tone"
            name="tone"
            maxLength={80}
            defaultValue={defaults?.tone ?? "confident and warm"}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="brief-audience">Audience</Label>
          <Input
            id="brief-audience"
            name="audience"
            maxLength={160}
            defaultValue={defaults?.audience ?? "general audience"}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="brief-cta">Call to action</Label>
          <Input
            id="brief-cta"
            name="callToAction"
            maxLength={120}
            defaultValue={defaults?.callToAction}
            placeholder="Book a demo"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="brief-brand">Brand</Label>
            <Input
              id="brief-brand"
              name="brandName"
              maxLength={60}
              defaultValue={defaults?.brandName}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="brief-language">Language</Label>
            <Input
              id="brief-language"
              name="language"
              maxLength={5}
              defaultValue={defaults?.language ?? "en"}
            />
          </div>
        </div>
      </div>
    </>
  );
}

function BriefForm({
  projects,
  onCancel,
}: {
  projects: { id: string; name: string }[];
  onCancel: () => void;
}) {
  const [state, action, pending] = useActionState<DirectorActionState, FormData>(
    createSessionAction,
    {},
  );
  return (
    <form action={action} className="flex flex-col gap-4">
      <BriefFields />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="brief-project">Project</Label>
        <Select id="brief-project" name="projectId" defaultValue="">
          <option value="">Create a new project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </div>
      <FormFeedback state={state} />
      <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Creating…" : "Start directing"}
        </Button>
      </div>
    </form>
  );
}
