import { forwardRef, type SelectHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, ...props }, ref) {
    return (
      <select
        ref={ref}
        className={cn(
          "h-10 w-full rounded-md border border-border-strong bg-graphite-950 px-3 text-sm text-foreground",
          "focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none",
          className,
        )}
        {...props}
      />
    );
  },
);
