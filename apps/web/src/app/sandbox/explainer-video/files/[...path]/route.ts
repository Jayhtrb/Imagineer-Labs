import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { explainerVideoRoot } from "@/lib/explainer-video/styles";
import { getViewerContext } from "@/lib/tenant";

export const dynamic = "force-dynamic";

const MIME: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".html": "text/html; charset=utf-8",
};

const ALLOWED_PREFIXES = ["core/runtime/", "node_modules/three/"];

/**
 * Allowlisted static proxy for the vendored Explainer Video runtime used by
 * the Studio preview. Only core/runtime and the minimal three.js subset are
 * readable; anything else returns 404.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const viewer = await getViewerContext();
  if (!viewer.user || !viewer.activeWorkspace) {
    return new Response("Not found", { status: 404 });
  }
  const { path } = await context.params;
  const relative = path.map((segment) => decodeURIComponent(segment)).join("/");
  if (!ALLOWED_PREFIXES.some((prefix) => relative.startsWith(prefix))) {
    return new Response("Not found", { status: 404 });
  }
  if (relative.split("/").some((segment) => segment === ".." || segment === ".")) {
    return new Response("Not found", { status: 404 });
  }
  const root = explainerVideoRoot();
  const target = resolve(root, relative);
  const rootWithSep = root.endsWith(sep) ? root : root + sep;
  if (!target.startsWith(rootWithSep)) return new Response("Not found", { status: 404 });
  try {
    const bytes = await readFile(target);
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": MIME[extname(target).toLowerCase()] ?? "application/octet-stream",
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
