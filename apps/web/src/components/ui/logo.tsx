import { useId } from "react";
import { cn } from "@/lib/utils";

export function LogoMark({ className }: { className?: string }) {
  // Unique per instance: duplicate SVG ids break when the first copy is hidden.
  const gradientId = `il-mark-${useId().replace(/:/g, "")}`;
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={cn("h-9 w-9 shrink-0 drop-shadow-[0_6px_10px_rgba(255,70,60,0.35)]", className)}
      fill="none"
    >
      <defs>
        <linearGradient
          id={gradientId}
          x1="0"
          y1="0"
          x2="32"
          y2="32"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#FF9A3D" />
          <stop offset="0.5" stopColor="#FF5A36" />
          <stop offset="1" stopColor="#FF2F45" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="10" fill={`url(#${gradientId})`} />
      <path d="M11 9v14" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      <path
        d="M16.5 9v14h6"
        stroke="#fff"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Logo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("flex items-center gap-2.5 text-foreground", className)}>
      <LogoMark />
      {!compact && (
        <span className="text-[16px] leading-tight font-extrabold tracking-[-0.02em]">
          Imagineer <span className="text-brand-gradient">Labs</span>
        </span>
      )}
    </span>
  );
}
