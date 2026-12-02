import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    // Skip static assets and image optimisation files.
    // Skip the account-free script sandbox and self-hosted Monaco too.
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|sandbox/|monaco/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
