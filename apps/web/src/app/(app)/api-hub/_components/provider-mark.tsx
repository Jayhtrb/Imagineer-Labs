import { PROVIDERS, type ProviderId } from "@imagineer/providers/catalog";
import { cn } from "@/lib/utils";

const ACCENTS = {
  orange: "bg-orange-500/12 text-orange-300 ring-orange-500/30",
  purple: "bg-purple-500/12 text-purple-300 ring-purple-500/30",
  graphite: "bg-graphite-800 text-graphite-100 ring-graphite-600",
} as const;

export function ProviderMark({
  provider,
  size = "md",
  className,
}: {
  provider: ProviderId;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const info = PROVIDERS[provider];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-lg font-semibold tracking-tight ring-1 ring-inset",
        ACCENTS[info.accent],
        size === "sm" && "h-7 w-7 text-[10px]",
        size === "md" && "h-10 w-10 text-xs",
        size === "lg" && "h-12 w-12 text-sm",
        className,
      )}
    >
      {info.monogram}
    </span>
  );
}
