"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { updateBudgetAction, type ActionState } from "../actions";
import { FormFeedback } from "./form-feedback";

export function BudgetForm({
  monthlyBudgetUsd,
  alertThresholdPct,
}: {
  monthlyBudgetUsd: number | null;
  alertThresholdPct: number;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(updateBudgetAction, {});

  return (
    <form action={action} className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="budget">Monthly budget (USD)</Label>
          <Input
            id="budget"
            name="monthlyBudgetUsd"
            type="number"
            min={0}
            step="0.01"
            inputMode="decimal"
            placeholder="No limit"
            defaultValue={monthlyBudgetUsd ?? ""}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="threshold">Alert at (%)</Label>
          <Input
            id="threshold"
            name="alertThresholdPct"
            type="number"
            min={1}
            max={100}
            step={1}
            defaultValue={alertThresholdPct}
          />
        </div>
      </div>
      <FormFeedback state={state} />
      <Button type="submit" variant="secondary" size="sm" disabled={pending} className="self-start">
        {pending ? "Saving…" : "Save budget"}
      </Button>
    </form>
  );
}
