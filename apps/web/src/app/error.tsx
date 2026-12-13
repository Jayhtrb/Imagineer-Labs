"use client";

import { CircleAlert } from "lucide-react";
import { useEffect } from "react";
import { buttonClassName } from "@/components/ui/button";

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[RootError boundary]", error);
  }, [error]);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-app-glow px-4 text-center">
      <CircleAlert className="h-8 w-8 text-danger" aria-hidden="true" />
      <h1 className="text-3xl font-semibold tracking-tight">Something went wrong</h1>
      <p className="text-muted">An unexpected error occurred. Please try again.</p>
      {error?.digest && <p className="text-xs text-subtle">Reference: {error.digest}</p>}
      <button
        type="button"
        onClick={() => reset()}
        className={buttonClassName({ variant: "secondary" })}
      >
        Try again
      </button>
    </main>
  );
}
