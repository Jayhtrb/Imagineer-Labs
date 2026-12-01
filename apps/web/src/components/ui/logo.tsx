import { useId } from "react";
import { cn } from "@/lib/utils";

export function LogoMark({ className }: { className?: string }) {
  // Unique per instance: duplicate SVG ids break when the first copy is hidden.
  const gradientId = `il-mark-${useId().replace(/:/g, "")}`;
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={cn("h-8 w-8 shrink-0", className)}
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
          <stop stopColor="#FF6B1A" />
          <stop offset="1" stopColor="#8B4DFF" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${gradientId})`} />
      <path d="M11 9v14" stroke="#0B0C0F" strokeWidth="3" strokeLinecap="round" />
      <path
        d="M16.5 9v14h6"
        stroke="#0B0C0F"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Logo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <LogoMark />
      {!compact && (
        <span className="text-[15px] leading-tight font-semibold tracking-tight">
          Imagineer <span className="text-brand-gradient">Labs</span>
        </span>
      )}
    </span>
  );
}
