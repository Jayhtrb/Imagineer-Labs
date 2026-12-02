import { sandboxDocument } from "@imagineer/code-mode";

/**
 * The transform-script sandbox runner. Loaded only inside an
 * `<iframe sandbox="allow-scripts">` by Code Mode. The document is static and
 * account-free; its CSP pins the runner script by hash, allows `eval` for the
 * user's script (inside a worker) and blocks every network request. The
 * `sandbox` CSP directive keeps it in an opaque origin even if opened directly.
 */
export const dynamic = "force-static";

export async function GET() {
  const { html, csp } = await sandboxDocument();
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=300",
    },
  });
}
