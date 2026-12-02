import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { ACTIVE_WORKSPACE_COOKIE, getViewerContext } from "@/lib/tenant";

/** Tokens are 64 hex chars (32 bytes); accept the database's 32–128 range. */
const TOKEN = /^[a-f0-9]{32,128}$/i;

/**
 * Accepts a workspace invite by token. Unauthenticated visitors are sent to
 * login and returned here; authenticated callers join the workspace and are
 * switched to it. The accept RPC is SECURITY DEFINER and handles expiry,
 * reuse, and membership idempotently.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const { origin } = request.nextUrl;

  if (!TOKEN.test(token)) {
    return NextResponse.redirect(new URL("/team?invite=error", origin));
  }

  const viewer = await getViewerContext();
  if (!viewer.user) {
    return NextResponse.redirect(
      new URL(`/login?next=${encodeURIComponent(`/invite/${token}`)}`, origin),
    );
  }

  const db = await createClient();
  const { data: workspaceId, error } = await db.rpc("accept_workspace_invite", {
    p_token: token,
  });
  if (error || !workspaceId) {
    return NextResponse.redirect(new URL("/team?invite=error", origin));
  }

  const cookieStore = await cookies();
  cookieStore.set(ACTIVE_WORKSPACE_COOKIE, workspaceId, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
  });
  revalidatePath("/", "layout");

  return NextResponse.redirect(new URL("/dashboard", origin));
}
