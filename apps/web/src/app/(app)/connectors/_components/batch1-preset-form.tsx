"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { createConnectorAction, type ConnectorActionState } from "../actions";

/**
 * One-click preset form for the built-in Batch 1 MCP bridge. The actual
 * executable/script paths come from the render worker's environment via
 * `${ENV:...}` placeholders; no paths or secrets are stored in the database.
 */
export function Batch1PresetForm({
  name,
  description,
  command,
  args,
  env,
  buttonLabel,
}: {
  name: string;
  description: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  buttonLabel: string;
}) {
  const [state, action, pending] = useActionState<ConnectorActionState, FormData>(
    createConnectorAction,
    {},
  );
  const envLines = Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="name" value={name} />
      <input type="hidden" name="description" value={description} />
      <input type="hidden" name="kind" value="mcp_stdio" />
      <input type="hidden" name="command" value={command} />
      <input type="hidden" name="args" value={args.join("\n")} />
      <input type="hidden" name="env" value={envLines} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="secondary" disabled={pending}>
          {pending ? "Adding…" : buttonLabel}
        </Button>
        <FormFeedback state={state} />
      </div>
    </form>
  );
}
