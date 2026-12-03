"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { absorbSkillAction, type AbsorbActionState } from "../actions";

export function AbsorbButton({ videoId, disabled }: { videoId: string; disabled?: boolean }) {
  const [state, action, pending] = useActionState<AbsorbActionState, FormData>(
    absorbSkillAction,
    {},
  );
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="videoId" value={videoId} />
      <Button type="submit" size="sm" disabled={pending || disabled}>
        {pending ? "Absorbing…" : "Absorb as skill"}
      </Button>
      {state.nonce ? <FormFeedback state={state} /> : null}
    </form>
  );
}
