"use client";

import { Trash2 } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Modal } from "@/components/ui/modal";
import { deleteCompositionAction, type VideoActionState } from "../actions";

export function DeleteCompositionButton({
  compositionId,
  projectId,
  name,
}: {
  compositionId: string;
  projectId: string;
  name: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<VideoActionState, FormData>(
    deleteCompositionAction,
    {},
  );
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setOpen(true)}
        className="self-start text-danger/90 hover:bg-danger/10 hover:text-danger sm:self-auto"
      >
        <Trash2 className="h-4 w-4" aria-hidden="true" />
        Delete
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Delete composition?"
        description={`“${name}” will be permanently deleted. Finished renders stay available on the Renders page.`}
      >
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="compositionId" value={compositionId} />
          <input type="hidden" name="projectId" value={projectId} />
          <FormFeedback state={state} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" disabled={pending}>
              {pending ? "Deleting…" : "Delete composition"}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
