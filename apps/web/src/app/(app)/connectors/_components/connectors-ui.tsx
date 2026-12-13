"use client";

import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  connectorJobStatusAction,
  createConnectorAction,
  deleteConnectorAction,
  discoverToolsAction,
  runToolAction,
  saveConnectorImageAction,
  toggleConnectorAction,
  type ConnectorActionState,
} from "../actions";

function useJobPoll(jobId: string | undefined) {
  const router = useRouter();
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    if (!jobId) return;
    let stopped = false;
    const startedAt = Date.now();
    const tick = async () => {
      const response = await connectorJobStatusAction(jobId);
      if (stopped) return;
      if (response.job) {
        setStatus(response.job.status);
        if (response.job.status === "succeeded" || response.job.status === "failed") {
          router.refresh();
          return;
        }
      }
      if (Date.now() - startedAt < 180_000) setTimeout(tick, 2_000);
      else setStatus("timeout");
    };
    void tick();
    return () => {
      stopped = true;
    };
  }, [jobId, router]);
  return status;
}

export function AddConnectorForm() {
  const [state, action, pending] = useActionState<ConnectorActionState, FormData>(
    createConnectorAction,
    {},
  );
  const [kind, setKind] = useState("mcp_stdio");
  const isStdio = kind === "mcp_stdio";
  return (
    <form action={action} className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cn-name">Name</Label>
          <Input id="cn-name" name="name" required maxLength={120} placeholder="Blender MCP" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cn-kind">Transport</Label>
          <Select
            id="cn-kind"
            name="kind"
            value={kind}
            onChange={(event) => setKind(event.target.value)}
          >
            <option value="mcp_stdio">stdio (command)</option>
            <option value="mcp_http">streamable HTTP (URL)</option>
          </Select>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="cn-description">Description (optional)</Label>
        <Input
          id="cn-description"
          name="description"
          maxLength={500}
          placeholder="What this connector is for"
        />
      </div>
      {isStdio ? (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cn-command">Command</Label>
            <Input id="cn-command" name="command" maxLength={500} placeholder="uvx" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cn-args">Arguments (one per line)</Label>
              <textarea
                id="cn-args"
                name="args"
                rows={3}
                placeholder={"blender-mcp"}
                className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cn-env">Environment (KEY=VALUE, one per line)</Label>
              <textarea
                id="cn-env"
                name="env"
                rows={3}
                placeholder={"BLENDER_HOST=${ENV:BLENDER_HOST}\nBLENDER_PORT=9876"}
                className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
              />
            </div>
          </div>
          <p className="text-xs text-subtle">
            {"${ENV:NAME}"} in values is resolved from the render worker&apos;s environment — no
            secrets are stored in the database.
          </p>
        </>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cn-url">Server URL</Label>
            <Input
              id="cn-url"
              name="url"
              maxLength={500}
              placeholder="https://mcp.example.com/mcp"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cn-headers">Headers (KEY: VALUE, one per line)</Label>
            <textarea
              id="cn-headers"
              name="headers"
              rows={2}
              placeholder={"Authorization: Bearer ${ENV:MCP_TOKEN}"}
              className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
            />
          </div>
        </>
      )}
      <FormFeedback state={state} />
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : "Add connector"}
        </Button>
      </div>
    </form>
  );
}

export function ConnectorAdminActions({
  connectorId,
  enabled,
}: {
  connectorId: string;
  enabled: boolean;
}) {
  const [discover, discoverAction, discovering] = useActionState<ConnectorActionState, FormData>(
    discoverToolsAction,
    {},
  );
  const [toggle, toggleAction, toggling] = useActionState<ConnectorActionState, FormData>(
    toggleConnectorAction,
    {},
  );
  const [remove, removeAction, removing] = useActionState<ConnectorActionState, FormData>(
    deleteConnectorAction,
    {},
  );
  const status = useJobPoll(discover.jobId);
  const state = discover.nonce ? discover : toggle.nonce ? toggle : remove;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <form action={discoverAction}>
          <input type="hidden" name="connectorId" value={connectorId} />
          <Button type="submit" size="sm" variant="secondary" disabled={discovering}>
            {discovering ? "Discovering…" : "Discover tools"}
          </Button>
        </form>
        <form action={toggleAction}>
          <input type="hidden" name="connectorId" value={connectorId} />
          <input type="hidden" name="enabled" value={String(!enabled)} />
          <Button type="submit" size="sm" variant="ghost" disabled={toggling}>
            {enabled ? "Disable" : "Enable"}
          </Button>
        </form>
        <form action={removeAction}>
          <input type="hidden" name="connectorId" value={connectorId} />
          <Button type="submit" size="sm" variant="ghost" disabled={removing}>
            Delete
          </Button>
        </form>
        {status && status !== "succeeded" && (
          <span className="text-xs text-subtle">job: {status}</span>
        )}
      </div>
      {state.nonce ? <FormFeedback state={state} /> : null}
    </div>
  );
}

export function ToolRunner({
  connectorId,
  toolName,
  description,
}: {
  connectorId: string;
  toolName: string;
  description: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<ConnectorActionState, FormData>(
    runToolAction,
    {},
  );
  const status = useJobPoll(state.jobId);
  return (
    <div className="rounded-lg border border-border bg-surface-raised p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-xs font-semibold text-foreground">{toolName}</p>
          {description && <p className="text-xs text-subtle">{description}</p>}
        </div>
        <Button size="sm" variant="secondary" onClick={() => setOpen((value) => !value)}>
          {open ? "Close" : "Run"}
        </Button>
      </div>
      {open && (
        <form action={action} className="mt-3 flex flex-col gap-2">
          <input type="hidden" name="connectorId" value={connectorId} />
          <input type="hidden" name="toolName" value={toolName} />
          <Label htmlFor={`args-${toolName}`}>Arguments (JSON object)</Label>
          <textarea
            id={`args-${toolName}`}
            name="arguments"
            rows={3}
            defaultValue="{}"
            className="rounded-md border border-border-strong bg-graphite-950 px-3 py-2 font-mono text-xs text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />{" "}
                  Queueing…
                </>
              ) : (
                "Call tool"
              )}
            </Button>
            {status && <span className="text-xs text-subtle">job: {status}</span>}
          </div>
          <FormFeedback state={state} />
        </form>
      )}
    </div>
  );
}

export function SaveImageForm({
  jobId,
  path,
  name,
}: {
  jobId: string;
  path: string;
  name: string;
}) {
  const [state, action, pending] = useActionState<ConnectorActionState, FormData>(
    saveConnectorImageAction,
    {},
  );
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="jobId" value={jobId} />
      <input type="hidden" name="path" value={path} />
      <input type="hidden" name="name" value={name} />
      <Button type="submit" size="sm" variant="secondary" disabled={pending}>
        {pending ? "Saving…" : "Save to asset library"}
      </Button>
      {state.nonce ? <FormFeedback state={state} /> : null}
    </form>
  );
}

export function ConnectorStatusBadge({ status }: { status: string }) {
  const tone =
    status === "ready"
      ? "success"
      : status === "error"
        ? "warning"
        : status === "disabled"
          ? "neutral"
          : "purple";
  return <Badge tone={tone}>{status}</Badge>;
}
