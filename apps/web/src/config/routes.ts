/** Route prefixes that require an authenticated user. */
export const PROTECTED_PREFIXES = [
  "/dashboard",
  "/quick-reel",
  "/projects",
  "/assets",
  "/renders",
  "/director",
  "/analyzer",
  "/absorb",
  "/skills",
  "/virality",
  "/team",
  "/api-hub",
  "/connectors",
  "/productions",
  "/blueprints",
  "/capabilities",
  "/channels",
  "/explainer",
  "/cinematic",
  "/video-tools",
  "/studio",
  "/settings",
] as const;

/** Auth pages that signed-in users should be redirected away from. */
export const AUTH_PATHS = ["/login", "/signup"] as const;

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix));
}

export function isAuthPath(pathname: string): boolean {
  return AUTH_PATHS.some((prefix) => matchesPrefix(pathname, prefix));
}

/** Only allow same-origin relative redirects to prevent open-redirect abuse. */
export function safeRedirectPath(next: string | null | undefined, fallback = "/dashboard"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) {
    return fallback;
  }
  return next;
}
