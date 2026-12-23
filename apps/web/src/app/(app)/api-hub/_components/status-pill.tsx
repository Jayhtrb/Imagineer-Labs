import type { ConnectionStatus } from "@imagineer/providers/catalog";
import { cn } from "@/lib/utils";

export const STATUS_META: Record<ConnectionStatus, { label: string; dot: string; pill: string }> = {
  healthy: {
    label: "Connected",
    dot: "bg-success shadow-[0_0_0_3px_rgb(52_211_153/0.18)]",
    pill: "border-success/30 bg-success/10 text-success",
  },
  untested: {
    label: "Not tested",
    dot: "bg-graphite-400",
    pill: "border-white/80 bg-white/70 text-muted",
  },
  rate_limited: {
    label: "Rate limited",
    dot: "bg-warning",
    pill: "border-warning/30 bg-warning/10 text-warning",
  },
  invalid_key: {
    label: "Invalid key",
    dot: "bg-danger",
    pill: "border-danger/30 bg-danger/10 text-danger",
  },
  unreachable: {
    label: "Unreachable",
    dot: "bg-danger",
    pill: "border-danger/30 bg-danger/10 text-danger",
  },
  error: {
    label: "Error",
    dot: "bg-danger",
    pill: "border-danger/30 bg-danger/10 text-danger",
  },
};

export function StatusDot({ status, className }: { status: ConnectionStatus; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block h-2 w-2 shrink-0 rounded-full",
        STATUS_META[status].dot,
        className,
      )}
    />
  );
}

export function StatusPill({ status }: { status: ConnectionStatus }) {
  const meta = STATUS_META[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        meta.pill,
      )}
    >
      <StatusDot status={status} className="h-1.5 w-1.5 shadow-none" />
      {meta.label}
    </span>
  );
}
