import { forwardRef, type SelectHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, ...props }, ref) {
    return (
      <select
        ref={ref}
        className={cn(
          "neo-select h-11 w-full rounded-[14px] px-4 text-sm text-foreground neo-field",
          "focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none",
          className,
        )}
        {...props}
      />
    );
  },
);
