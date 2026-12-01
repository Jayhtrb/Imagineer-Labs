"use client";

import {
  keyFormatWarning,
  PROVIDER_LIST,
  PROVIDERS,
  type ProviderId,
} from "@imagineer/providers/catalog";
import { ExternalLink, Lock, Plus } from "lucide-react";
import {
  createContext,
  useActionState,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/lib/utils";
import { createConnectionAction, type ActionState } from "../actions";
import { FormFeedback } from "./form-feedback";
import { ProviderMark } from "./provider-mark";

interface ConnectDialogContextValue {
  canManage: boolean;
  open: (provider?: ProviderId) => void;
}

const ConnectDialogContext = createContext<ConnectDialogContextValue>({
  canManage: false,
  open: () => {},
});

export function useConnectDialog() {
  return useContext(ConnectDialogContext);
}

/** Hosts the "Add connection" dialog so any button on the page can open it. */
export function ConnectDialogProvider({
  canManage,
  children,
}: {
  canManage: boolean;
  children: ReactNode;
}) {
  const [provider, setProvider] = useState<ProviderId | null>(null);
  const [session, setSession] = useState(0);

  const open = useCallback((next: ProviderId = "openai") => {
    setProvider(next);
    setSession((s) => s + 1);
  }, []);
  const value = useMemo(() => ({ canManage, open }), [canManage, open]);

  return (
    <ConnectDialogContext.Provider value={value}>
      {children}
      {canManage && (
        <Modal
          open={provider !== null}
          onClose={() => setProvider(null)}
          title="Add API connection"
          description="Keys are encrypted on the server and never shown again."
          className="max-w-xl"
        >
          {provider && (
            <ConnectForm
              key={session}
              initialProvider={provider}
              onDone={() => setProvider(null)}
            />
          )}
        </Modal>
      )}
    </ConnectDialogContext.Provider>
  );
}

export function ConnectButton({
  provider,
  label = "Add connection",
  variant = "primary",
}: {
  provider?: ProviderId;
  label?: string;
  variant?: "primary" | "secondary" | "ghost";
}) {
  const { canManage, open } = useConnectDialog();
  if (!canManage) return null;
  return (
    <Button
      variant={variant}
      size={variant === "ghost" ? "sm" : "md"}
      onClick={() => open(provider)}
    >
      <Plus className="h-4 w-4" aria-hidden="true" />
      {label}
    </Button>
  );
}

function ConnectForm({
  initialProvider,
  onDone,
}: {
  initialProvider: ProviderId;
  onDone: () => void;
}) {
  const [provider, setProvider] = useState<ProviderId>(initialProvider);
  const [apiKey, setApiKey] = useState("");
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    createConnectionAction,
    {},
  );
  const info = PROVIDERS[provider];
  const warning = apiKey.length > 6 ? keyFormatWarning(provider, apiKey) : null;

  useEffect(() => {
    if (state.ok) onDone();
  }, [state, onDone]);

  return (
    <form action={formAction} className="flex flex-col gap-5">
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-graphite-200">Provider</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {PROVIDER_LIST.map((p) => (
            <label
              key={p.id}
              className={cn(
                "flex cursor-pointer flex-col items-center gap-2 rounded-lg border px-2 py-3 text-center text-xs font-medium transition-colors",
                "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring",
                provider === p.id
                  ? "border-orange-500/60 bg-orange-500/8 text-foreground"
                  : "border-border bg-surface-raised text-muted hover:border-border-strong hover:text-foreground",
              )}
            >
              <input
                type="radio"
                name="provider"
                value={p.id}
                checked={provider === p.id}
                onChange={() => setProvider(p.id)}
                className="sr-only"
              />
              <ProviderMark provider={p.id} size="sm" />
              {p.name}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="connection-label">Name</Label>
        <Input
          id="connection-label"
          name="label"
          required
          maxLength={60}
          defaultValue={`${info.name} — Production`}
          key={provider}
        />
        <p className="text-xs text-subtle">
          Use names like “Production” or “Client X” to tell profiles apart.
        </p>
      </div>

      {info.requiresBaseUrl && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="connection-base-url">Base URL</Label>
          <Input
            id="connection-base-url"
            name="baseUrl"
            type="url"
            inputMode="url"
            required
            placeholder="https://llm.example.com/v1"
            autoComplete="off"
          />
          <p className="text-xs text-subtle">
            Must be a public HTTPS endpoint that implements the OpenAI{" "}
            <code className="font-mono">/models</code> API.
          </p>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="connection-key">API key</Label>
          {info.keysUrl && (
            <a
              href={info.keysUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1 text-xs text-orange-300 hover:text-orange-200"
            >
              Get a key <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
        <Input
          id="connection-key"
          name="apiKey"
          type="password"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder={info.keyPlaceholder}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          className="font-mono"
        />
        {warning ? (
          <p className="text-xs text-warning">{warning}</p>
        ) : (
          <p className="flex items-center gap-1.5 text-xs text-subtle">
            <Lock className="h-3 w-3" aria-hidden="true" />
            Encrypted with AES-256-GCM before it is stored. Only the last 4 characters are kept for
            display.
          </p>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm text-muted">
        <input
          type="checkbox"
          name="testAfterSave"
          defaultChecked
          className="h-4 w-4 rounded border-border-strong bg-graphite-950 accent-orange-500"
        />
        Test the connection and discover models after saving
      </label>

      <FormFeedback state={state.ok ? {} : state} />

      <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save connection"}
        </Button>
      </div>
    </form>
  );
}
