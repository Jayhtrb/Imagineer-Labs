import { z } from "zod";

const publicEnvSchema = z.object({
  NEXT_PUBLIC_SITE_URL: z.url().default("http://localhost:3000"),
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

type RawEnv = Record<string, string | undefined>;

/**
 * Reads public env vars. `NEXT_PUBLIC_*` values must be referenced literally so
 * Next.js can inline them into the client bundle.
 */
function readRawPublicEnv(): RawEnv {
  return {
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL || undefined,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL || undefined,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || undefined,
  };
}

export function parsePublicEnv(raw: RawEnv): PublicEnv | null {
  const result = publicEnvSchema.safeParse(raw);
  return result.success ? result.data : null;
}

/** Returns validated Supabase config, or `null` when Supabase is not configured. */
export function getPublicEnv(): PublicEnv | null {
  return parsePublicEnv(readRawPublicEnv());
}

export function isSupabaseConfigured(): boolean {
  return getPublicEnv() !== null;
}

/** Like `getPublicEnv` but throws a descriptive error when configuration is missing. */
export function requirePublicEnv(): PublicEnv {
  const env = getPublicEnv();
  if (!env) {
    throw new Error(
      "Supabase is not configured. Copy apps/web/.env.example to apps/web/.env.local and set " +
        "NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY. See docs/SETUP.md.",
    );
  }
  return env;
}
