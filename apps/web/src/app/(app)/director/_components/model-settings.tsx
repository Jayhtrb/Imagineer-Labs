"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { ModelChain, ModelOption } from "@/lib/director/service";
import { saveDirectorSettingsAction, type DirectorActionState } from "../actions";

const SLOTS = 3;

/** Ordered model chain: the Director tries each in turn (provider fallback). */
export function ModelSettings({
  options,
  chain,
  temperature,
  canEdit,
}: {
  options: ModelOption[];
  chain: ModelChain;
  temperature: number | null;
  canEdit: boolean;
}) {
  const [state, action, pending] = useActionState<DirectorActionState, FormData>(
    saveDirectorSettingsAction,
    {},
  );
  const [rows, setRows] = useState(() =>
    Array.from({ length: SLOTS }, (_, i) => chain[i] ?? { connectionId: "", model: "" }),
  );

  return (
    <form action={action} className="flex flex-col gap-3">
      <fieldset disabled={!canEdit} className="flex flex-col gap-3">
        {rows.map((row, i) => {
          const option = options.find((o) => o.connectionId === row.connectionId);
          return (
            <div key={i} className="grid grid-cols-[auto_1fr_1fr] items-center gap-2">
              <span className="w-5 text-xs text-subtle tabular-nums">{i + 1}.</span>
              <Select
                name="connectionId"
                aria-label={`Model ${i + 1} connection`}
                value={row.connectionId}
                onChange={(e) => {
                  const o = options.find((x) => x.connectionId === e.target.value);
                  setRows((r) =>
                    r.map((x, j) =>
                      j === i ? { connectionId: e.target.value, model: o?.defaultModel ?? "" } : x,
                    ),
                  );
                }}
              >
                <option value="">{i === 0 ? "Automatic" : "—"}</option>
                {options.map((o) => (
                  <option key={o.connectionId} value={o.connectionId}>
                    {o.label} · {o.providerName}
                    {o.status === "invalid_key" ? " (invalid key)" : ""}
                  </option>
                ))}
              </Select>
              <Select
                name="model"
                aria-label={`Model ${i + 1}`}
                value={row.model}
                onChange={(e) =>
                  setRows((r) => r.map((x, j) => (j === i ? { ...x, model: e.target.value } : x)))
                }
                disabled={!option}
              >
                {!option && <option value="">—</option>}
                {option && option.models.length === 0 && (
                  <option value="">Test the connection to discover models</option>
                )}
                {option?.models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </div>
          );
        })}
        <div className="flex items-end gap-3">
          <div className="flex w-32 flex-col gap-1.5">
            <Label htmlFor="director-temperature">Temperature</Label>
            <Input
              id="director-temperature"
              name="temperature"
              type="number"
              min={0}
              max={2}
              step={0.1}
              defaultValue={temperature ?? ""}
              placeholder="Default"
            />
          </div>
          {canEdit && (
            <Button type="submit" variant="secondary" disabled={pending}>
              {pending ? "Saving…" : "Save models"}
            </Button>
          )}
        </div>
      </fieldset>
      <p className="text-xs text-subtle">
        The Director tries models in order and falls back on errors or unusable output. Leave empty
        to use every LLM connection in the API Hub automatically. Usage is recorded per attempt.
      </p>
      <FormFeedback state={state} />
    </form>
  );
}
