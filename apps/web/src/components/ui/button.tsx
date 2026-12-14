import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const variants = {
  primary:
    "bg-primary bg-[linear-gradient(135deg,#ff9a3d_0%,#ff5a36_46%,#ff2f45_100%)] text-white shadow-[0_14px_26px_-12px_rgba(255,70,60,0.75),inset_0_1px_0_rgba(255,255,255,0.4)] hover:brightness-[1.06] active:translate-y-px",
  accent:
    "bg-[linear-gradient(150deg,#262a52_0%,#151731_55%,#0e1022_100%)] text-white shadow-[0_12px_24px_-12px_rgba(20,22,46,0.65),inset_0_1px_0_rgba(255,255,255,0.18)] hover:brightness-110 active:translate-y-px",
  secondary:
    "border border-white/80 bg-surface-raised bg-[linear-gradient(145deg,#fcfcfe,#e9ebf1)] text-foreground shadow-[6px_6px_14px_rgba(160,165,180,0.38),-6px_-6px_14px_rgba(255,255,255,0.92)] hover:text-orange-600 active:translate-y-px",
  ghost: "text-muted hover:bg-white/70 hover:text-foreground",
  danger: "border border-danger/25 bg-danger/10 text-danger hover:bg-danger/15",
} as const;

const sizes = {
  sm: "h-9 px-4 text-sm gap-1.5",
  md: "h-11 px-5 text-sm gap-2",
  lg: "h-12 px-6 text-base gap-2",
  icon: "h-11 w-11 rounded-full",
} as const;

export type ButtonVariant = keyof typeof variants;
export type ButtonSize = keyof typeof sizes;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function buttonClassName({
  variant = "primary",
  size = "md",
  className,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
} = {}) {
  return cn(
    "inline-flex shrink-0 items-center justify-center rounded-full font-semibold whitespace-nowrap",
    "transition-all duration-150 ease-out-quart",
    "disabled:pointer-events-none disabled:opacity-50",
    variants[variant],
    sizes[size],
    className,
  );
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={buttonClassName({ variant, size, className })}
      {...props}
    />
  );
});
