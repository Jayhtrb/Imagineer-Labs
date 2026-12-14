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
          background: "#e7e8ee",
          color: "#1a1c2c",
          fontFamily: "system-ui, -apple-system, sans-serif",
        }}
      >
        <main style={{ maxWidth: 480, padding: 32, textAlign: "center" }}>
          <h1 style={{ fontSize: 24, fontWeight: 600, margin: 0 }}>Something went wrong</h1>
          <p style={{ fontSize: 14, color: "#5c6174", marginTop: 8 }}>
            An unexpected error occurred. Please try again.
          </p>
          {error?.digest && (
            <p style={{ fontSize: 12, color: "#8a8fa2", marginTop: 8 }}>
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
              border: "1px solid #ffffff",
              background: "linear-gradient(135deg,#ff9a3d,#ff2f45)",
              color: "#1a1c2c",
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
