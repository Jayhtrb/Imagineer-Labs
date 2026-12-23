import { getViewerContext } from "@/lib/tenant";
import { buildExplainerPreviewHtml } from "@/lib/explainer-video/styles";

export const dynamic = "force-dynamic";

/**
 * Same-origin preview document for one Explainer Video style. The style demo
 * is served through the frameable /sandbox path with a strict CSP and rewritten
 * module imports that resolve under /sandbox/explainer-video/files.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ styleId: string }> },
): Promise<Response> {
  const { styleId } = await context.params;
  const viewer = await getViewerContext();
  if (!viewer.user || !viewer.activeWorkspace) {
    return new Response("Not found", { status: 404 });
  }
  const html = buildExplainerPreviewHtml(styleId);
  if (!html) return new Response("Not found", { status: 404 });
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store, max-age=0",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy":
        "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; frame-ancestors 'self'",
    },
  });
}
