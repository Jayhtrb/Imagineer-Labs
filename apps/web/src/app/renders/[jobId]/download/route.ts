import { NextResponse, type NextRequest } from "next/server";
import { isSupabaseConfigured } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";
import { DOWNLOAD_KINDS, getRenderDownloadUrl, type DownloadKind } from "@/lib/video/service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Redirects to a 60-second signed URL for a render output. Both the job lookup
 * and URL signing run under the user's session, so RLS decides access.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ jobId: string }> },
) {
  const { jobId } = await params;
  const kind = request.nextUrl.searchParams.get("kind") ?? "mp4";
  if (!UUID.test(jobId) || !(kind in DOWNLOAD_KINDS) || !isSupabaseConfigured()) {
    return new NextResponse("Not found", { status: 404 });
  }
  const db = await createClient();
  const { data } = await db.auth.getUser();
  if (!data.user) return NextResponse.redirect(new URL("/login", request.nextUrl.origin));

  const url = await getRenderDownloadUrl(db, jobId, kind as DownloadKind);
  if (!url) return new NextResponse("This file is not available.", { status: 404 });
  return NextResponse.redirect(url, { headers: { "Cache-Control": "no-store" } });
}
