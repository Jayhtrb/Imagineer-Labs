"use client";

import { PROVIDERS } from "@imagineer/providers/catalog";
import { Boxes, KeyRound, Lock, RefreshCw, Timer, Trash2 } from "lucide-react";
import { useActionState, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import type { ConnectionSummary } from "@/lib/api-hub/service";
import { cn } from "@/lib/utils";
import {
  removeConnectionAction,
  replaceKeyAction,
  testConnectionAction,
  type ActionState,
} from "../actions";
import { FormFeedback } from "./form-feedback";
import { ProviderMark } from "./provider-mark";
import { StatusPill } from "./status-pill";

interface ConnectionCardProps {
  connection: ConnectionSummary;
  models: string[];
  canUse: boolean;
  canManage: boolean;
  /** Pre-formatted on the server to avoid hydration drift. */
  lastTestedLabel: string;
  rotatedLabel: string;
}

export function ConnectionCard({
  connection,
  models,
  canUse,
  canManage,
  lastTestedLabel,
  rotatedLabel,
}: ConnectionCardProps) {
  const info = PROVIDERS[connection.provider];
  const [testState, testAction, testing] = useActionState<ActionState, FormData>(
    testConnectionAction,
    {},
  );
  const [dialog, setDialog] = useState<"replace" | "remove" | null>(null);
  const needsAttention = !["healthy", "untested"].includes(connection.status);

  return (
    <article
      aria-label={`${connection.label} (${info.name})`}
      className={cn(
        "rounded-lg border bg-surface shadow-card transition-colors",
        needsAttention ? "border-danger/25" : "border-border",
      )}
    >
      <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:p-5">
        <ProviderMark provider={connection.provider} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="truncate font-semibold text-foreground">{connection.label}</h3>
            <StatusPill status={connection.status} />
          </div>
          <p className="mt-0.5 truncate text-sm text-muted">
            {info.name}
            {connection.baseUrl && <span className="text-subtle"> · {connection.baseUrl}</span>}
          </p>

          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
            <Meta icon={KeyRound} label="Key">
              <span className="font-mono text-graphite-200">{connection.keyHint}</span>
            </Meta>
            <Meta icon={Boxes} label="Models">
              {connection.modelsCount}
            </Meta>
            <Meta icon={Timer} label="Latency">
              {connection.lastLatencyMs != null ? `${connection.lastLatencyMs} ms` : "—"}
            </Meta>
            <Meta icon={RefreshCw} label="Tested">
              {lastTestedLabel}
            </Meta>
          </dl>

          {connection.statusMessage && connection.status !== "untested" && (
            <p className={cn("mt-3 text-xs", needsAttention ? "text-danger" : "text-subtle")}>
              {connection.statusMessage}
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap gap-2 sm:flex-col sm:items-stretch">
          {canUse && (
            <form action={testAction}>
              <input type="hidden" name="credentialId" value={connection.id} />
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                disabled={testing}
                className="w-full"
              >
                <RefreshCw
                  className={cn("h-3.5 w-3.5", testing && "animate-spin")}
                  aria-hidden="true"
                />
                {testing ? "Testing…" : "Test"}
              </Button>
            </form>
          )}
          {canManage && (
            <>
              <Button variant="ghost" size="sm" onClick={() => setDialog("replace")}>
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                Replace key
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDialog("remove")}
                className="text-danger/90 hover:bg-danger/10 hover:text-danger"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Remove
              </Button>
            </>
          )}
        </div>
      </div>

      {(testState.error || testState.message) && (
        <div className="px-4 pb-4 sm:px-5" aria-live="polite">
          <FormFeedback state={testState} />
        </div>
      )}

      {models.length > 0 && (
        <details className="group border-t border-border">
          <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-2.5 text-xs font-medium text-muted hover:text-foreground sm:px-5">
            <span>Available models ({connection.modelsCount})</span>
            <span
              className="text-subtle transition-transform group-open:rotate-180"
              aria-hidden="true"
            >
              ▾
            </span>
          </summary>
          <ul className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto px-4 pb-4 sm:px-5">
            {models.map((model) => (
              <li
                key={model}
                className="rounded-md border border-border bg-graphite-950 px-2 py-1 font-mono text-[11px] text-graphite-200"
              >
                {model}
              </li>
            ))}
            {connection.modelsCount > models.length && (
              <li className="px-2 py-1 text-[11px] text-subtle">
                +{connection.modelsCount - models.length} more
              </li>
            )}
          </ul>
        </details>
      )}

      {canManage && (
        <>
          <Modal
            open={dialog === "replace"}
            onClose={() => setDialog(null)}
            title={`Replace key · ${connection.label}`}
            description={`The current key (${connection.keyHint}) is overwritten and cannot be recovered. Last rotated ${rotatedLabel}.`}
          >
            {dialog === "replace" && (
              <ReplaceKeyForm
                credentialId={connection.id}
                placeholder={info.keyPlaceholder}
                onDone={() => setDialog(null)}
              />
            )}
          </Modal>
          <Modal
            open={dialog === "remove"}
            onClose={() => setDialog(null)}
            title="Remove connection?"
            description={`“${connection.label}” and its encrypted key will be permanently deleted. Usage history is kept.`}
          >
            {dialog === "remove" && (
              <RemoveForm credentialId={connection.id} onDone={() => setDialog(null)} />
            )}
          </Modal>
        </>
      )}
    </article>
  );
}

function Meta({
  icon: Icon,
  label,
  children,
}: {
  icon: typeof KeyRound;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1 text-subtle">
        <Icon className="h-3 w-3" aria-hidden="true" />
        {label}
      </dt>
      <dd className="mt-0.5 truncate text-graphite-100">{children}</dd>
    </div>
  );
}

function ReplaceKeyForm({
  credentialId,
  placeholder,
  onDone,
}: {
  credentialId: string;
  placeholder: string;
  onDone: () => void;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(replaceKeyAction, {});
  useEffect(() => {
    if (state.ok) onDone();
  }, [state, onDone]);

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="credentialId" value={credentialId} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`replace-${credentialId}`}>New API key</Label>
        <Input
          id={`replace-${credentialId}`}
          name="apiKey"
          type="password"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          className="font-mono"
        />
        <p className="flex items-center gap-1.5 text-xs text-subtle">
          <Lock className="h-3 w-3" aria-hidden="true" />
          The new key is encrypted and tested immediately.
        </p>
      </div>
      <FormFeedback state={state.ok ? {} : state} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Replacing…" : "Replace key"}
        </Button>
      </div>
    </form>
  );
}

function RemoveForm({ credentialId, onDone }: { credentialId: string; onDone: () => void }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    removeConnectionAction,
    {},
  );
  useEffect(() => {
    if (state.ok) onDone();
  }, [state, onDone]);

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="credentialId" value={credentialId} />
      <FormFeedback state={state.ok ? {} : state} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="danger" disabled={pending}>
          {pending ? "Removing…" : "Remove connection"}
        </Button>
      </div>
    </form>
  );
}
