"use client";

import type { SkillKind } from "@imagineer/skills";
import { Plus, Pencil } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import type { SkillSummary } from "@/lib/skills/service";
import { PLATFORM_LABELS, PLATFORM_OPTIONS, SKILL_KIND_LABELS } from "@/lib/skills/schemas";
import { createSkillAction, updateSkillAction, type SkillActionState } from "../actions";

const DEFAULT_CONTENT: Record<SkillKind, string> = {
  hook: JSON.stringify(
    {
      beats: [
        { beat: "question", guidance: "Open with the viewer's own problem." },
        { beat: "bold_claim", guidance: "Promise a concrete outcome." },
        { beat: "payoff", guidance: "Delay the answer to earn a re-watch." },
      ],
    },
    null,
    2,
  ),
  template: JSON.stringify(
    {
      targetPacing: "fast",
      sceneCount: 6,
      transition: "hard_cut",
      visualGuidance: "One dominant subject per scene.",
    },
    null,
    2,
  ),
  framework: JSON.stringify(
    {
      acts: [
        { act: "Problem", guidance: "Name the pain in the viewer's words." },
        { act: "Agitate", guidance: "Show the cost of not solving it." },
        { act: "Solve", guidance: "Deliver one clear, repeatable solution." },
      ],
    },
    null,
    2,
  ),
  technique: JSON.stringify(
    {
      steps: [
        { step: "tease", guidance: "End each scene on an open loop." },
        { step: "bridge", guidance: "Carry the loop into the next scene." },
        { step: "close", guidance: "Close old loops only after opening new ones." },
      ],
    },
    null,
    2,
  ),
};

type SkillAction = (prev: SkillActionState, formData: FormData) => Promise<SkillActionState>;

function SkillForm({
  action,
  defaults,
  submitLabel,
  onCancel,
}: {
  action: SkillAction;
  defaults?: Partial<{
    id: string;
    name: string;
    kind: SkillKind;
    description: string;
    platform: string;
    tags: string;
    content: string;
  }>;
  submitLabel: string;
  onCancel: () => void;
}) {
  const editing = Boolean(defaults?.id);
  const [state, formAction, pending] = useActionState<SkillActionState, FormData>(action, {});
  const [kind, setKind] = useState<SkillKind>(defaults?.kind ?? "hook");
  const [content, setContent] = useState(
    () => defaults?.content ?? DEFAULT_CONTENT[defaults?.kind ?? "hook"],
  );

  return (
    <form action={formAction} className="flex flex-col gap-4">
      {editing && <input type="hidden" name="id" value={defaults!.id} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="skill-name">Name</Label>
          <Input
            id="skill-name"
            name="name"
            required
            maxLength={160}
            defaultValue={defaults?.name}
            placeholder="First 3 Seconds Hook"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="skill-kind">Kind</Label>
          <Select
            id="skill-kind"
            name="kind"
            value={kind}
            onChange={(e) => {
              const next = e.target.value as SkillKind;
              setKind(next);
              if (!editing) setContent(DEFAULT_CONTENT[next]);
            }}
          >
            {(Object.keys(SKILL_KIND_LABELS) as SkillKind[]).map((k) => (
              <option key={k} value={k}>
                {SKILL_KIND_LABELS[k]}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="skill-platform">Platform</Label>
          <Select id="skill-platform" name="platform" defaultValue={defaults?.platform ?? ""}>
            <option value="">Any platform</option>
            {PLATFORM_OPTIONS.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABELS[p]}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="skill-tags">Tags</Label>
          <Input
            id="skill-tags"
            name="tags"
            defaultValue={defaults?.tags}
            placeholder="hook, retention (comma-separated)"
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="skill-description">Description</Label>
        <textarea
          id="skill-description"
          name="description"
          rows={2}
          maxLength={2000}
          defaultValue={defaults?.description}
          placeholder="What this skill is for and when to use it."
          className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground placeholder:text-subtle focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="skill-content">Content (JSON)</Label>
        <textarea
          id="skill-content"
          name="content"
          required
          rows={10}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          spellCheck={false}
          className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 font-mono text-xs text-foreground placeholder:text-subtle focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
        />
        <p className="text-xs text-subtle">
          Any JSON object works — beats, acts, templates or steps.
        </p>
      </div>

      <FormFeedback state={state} />
      <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function NewSkillButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        New skill
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New skill"
        description="Create a reusable hook, template, framework or technique for your workspace."
        className="max-w-2xl"
      >
        {open && (
          <SkillForm
            action={createSkillAction}
            submitLabel="Create skill"
            onCancel={() => setOpen(false)}
          />
        )}
      </Modal>
    </>
  );
}

export function EditSkillButton({ skill }: { skill: SkillSummary }) {
  const [open, setOpen] = useState(false);
  const defaults = {
    id: skill.id,
    name: skill.name,
    kind: skill.kind,
    description: skill.description ?? "",
    platform: skill.platform ?? "",
    tags: skill.tags.join(", "),
    content: JSON.stringify(skill.content, null, 2),
  };
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
        Edit
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Edit skill"
        description="Update the skill's metadata or content."
        className="max-w-2xl"
      >
        {open && (
          <SkillForm
            action={updateSkillAction}
            defaults={defaults}
            submitLabel="Save changes"
            onCancel={() => setOpen(false)}
          />
        )}
      </Modal>
    </>
  );
}
