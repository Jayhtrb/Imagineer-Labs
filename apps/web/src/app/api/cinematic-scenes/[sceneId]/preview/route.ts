import { createClient } from "@/lib/supabase/server";
import { getCinematicPreviewHtml } from "@/lib/cinematic-scene/service";
import { getViewerContext } from "@/lib/tenant";

export const dynamic = "force-dynamic";

/**
 * Live preview document for the Cinematic Scene Studio iframe. It is built on
 * demand from the scene's current saved version at preview resolution, using
 * the same Browser Studio CSP/sandbox builder as final renders (no network).
 * Not a render job and never stored as the final clip.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ sceneId: string }> },
): Promise<Response> {
  const { sceneId } = await context.params;
  const viewer = await getViewerContext();
  if (!viewer.user || !viewer.activeWorkspace) {
    return new Response("Not found", { status: 404 });
  }
  try {
    const db = await createClient();
    const preview = await getCinematicPreviewHtml(db, viewer.activeWorkspace.id, sceneId);
    if (!preview) return new Response("Not found", { status: 404 });
    return new Response(preview.html, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store, max-age=0",
      },
    });
  } catch (error) {
    console.error(
      "[cinematic-scene] preview failed",
      error instanceof Error ? error.name : "unknown",
    );
    return new Response("Preview unavailable", { status: 500 });
  }
}
