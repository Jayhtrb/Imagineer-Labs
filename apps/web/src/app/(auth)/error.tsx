"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/** Renders inside the auth card, so the logo and home link stay available. */
export default function AuthError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[AuthError boundary]", error);
  }, [error]);

  return (
    <div className="text-center">
      <h1 className="text-base font-semibold text-foreground">Something went wrong</h1>
      <p className="mt-1 text-sm text-muted">We couldn&apos;t load this page. Please try again.</p>
      {error?.digest && <p className="mt-2 text-xs text-subtle">Reference: {error.digest}</p>}
      <Button onClick={() => reset()} className="mt-6">
        Try again
      </Button>
    </div>
  );
}
