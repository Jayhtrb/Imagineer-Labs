"use client";

import { useEffect } from "react";

/**
 * Replaces the root layout when an error escapes it. Renders its own document
 * (no global styles), so layout is expressed with inline styles.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[GlobalError boundary]", error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0b0c0f",
          color: "#e7e7ea",
          fontFamily: "system-ui, -apple-system, sans-serif",
        }}
      >
        <main style={{ maxWidth: 480, padding: 32, textAlign: "center" }}>
          <h1 style={{ fontSize: 24, fontWeight: 600, margin: 0 }}>Something went wrong</h1>
          <p style={{ fontSize: 14, color: "#9c9ca8", marginTop: 8 }}>
            An unexpected error occurred. Please try again.
          </p>
          {error?.digest && (
            <p style={{ fontSize: 12, color: "#6f6f7a", marginTop: 8 }}>
              Reference: {error.digest}
            </p>
          )}
          <button
            type="button"
            onClick={() => reset()}
            style={{
              marginTop: 24,
              padding: "10px 20px",
              fontSize: 14,
              fontWeight: 500,
              borderRadius: 6,
              border: "1px solid #333339",
              background: "#1a1a1f",
              color: "#e7e7ea",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
