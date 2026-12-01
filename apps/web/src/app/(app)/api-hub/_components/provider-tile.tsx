"use client";

import { PROVIDERS, type ConnectionStatus, type ProviderId } from "@imagineer/providers/catalog";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { useConnectDialog } from "./connect-dialog";
import { ProviderMark } from "./provider-mark";
import { STATUS_META, StatusDot } from "./status-pill";

export function ProviderTile({
  provider,
  count,
  status,
}: {
  provider: ProviderId;
  count: number;
  status: ConnectionStatus | null;
}) {
  const info = PROVIDERS[provider];
  const { canManage, open } = useConnectDialog();

  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <ProviderMark provider={provider} />
        {status ? (
          <span className="flex items-center gap-1.5 text-xs text-muted">
            <StatusDot status={status} />
            {count}
            <span className="hidden sm:inline">{count === 1 ? " profile" : " profiles"}</span>
          </span>
        ) : (
          canManage && (
            <span className="flex items-center gap-0.5 text-xs font-medium text-orange-300 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
              Connect <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </span>
          )
        )}
      </div>
      <h3 className="mt-3 text-sm font-semibold text-foreground sm:mt-4 sm:text-base">
        {info.name}
      </h3>
      <p className="mt-1 hidden text-xs text-muted sm:line-clamp-2">{info.description}</p>
      {status && <span className="sr-only">Status: {STATUS_META[status].label}</span>}
    </>
  );

  const className = cn(
    "group flex h-full w-full flex-col justify-start rounded-lg border bg-surface p-3 text-left shadow-card transition-colors sm:p-4",
    status ? "border-border-strong" : "border-border",
  );

  if (!canManage) return <div className={className}>{body}</div>;
  return (
    <button
      type="button"
      onClick={() => open(provider)}
      className={cn(className, "hover:border-orange-500/40 hover:bg-surface-raised")}
      aria-label={`Add ${info.name} connection`}
    >
      {body}
    </button>
  );
}
