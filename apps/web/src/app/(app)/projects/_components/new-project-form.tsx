"use client";

import { Plus } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { createProjectAction, type VideoActionState } from "../actions";

export function NewProjectButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        New project
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New project"
        description="Projects group the compositions for one piece of work."
      >
        {open && <NewProjectForm onCancel={() => setOpen(false)} />}
      </Modal>
    </>
  );
}

function NewProjectForm({ onCancel }: { onCancel: () => void }) {
  const [state, action, pending] = useActionState<VideoActionState, FormData>(
    createProjectAction,
    {},
  );
  return (
    <form action={action} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="project-name">Name</Label>
        <Input
          id="project-name"
          name="name"
          required
          maxLength={120}
          placeholder="Spring launch campaign"
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="project-description">Description (optional)</Label>
        <Input id="project-description" name="description" maxLength={2000} />
      </div>
      <FormFeedback state={state} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Creating…" : "Create project"}
        </Button>
      </div>
    </form>
  );
}
