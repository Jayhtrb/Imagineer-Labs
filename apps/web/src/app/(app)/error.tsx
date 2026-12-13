"use client";

import { CircleAlert } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[AppError boundary]", error);
  }, [error]);

  return (
    <div className="bg-card flex flex-col items-center justify-center rounded-lg border border-border px-6 py-16 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-danger/10 text-danger">
        <CircleAlert className="h-6 w-6" aria-hidden="true" />
      </span>
      <h2 className="mt-4 text-base font-semibold text-foreground">Something went wrong</h2>
      <p className="mt-1 max-w-sm text-sm text-muted">
        We hit an unexpected error. Please try again.
      </p>
      {error?.digest && <p className="mt-2 text-xs text-subtle">Reference: {error.digest}</p>}
      <Button onClick={() => reset()} className="mt-6">
        Try again
      </Button>
    </div>
  );
}
