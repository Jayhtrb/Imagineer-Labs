import type { Metadata } from "next";
import { safeRedirectPath } from "@/config/routes";
import { signIn } from "../actions";
import { AuthForm } from "../auth-form";

export const metadata: Metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  "not-configured": "Authentication is not configured yet. See docs/SETUP.md.",
  "auth-callback": "That sign-in link is invalid or has expired.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const { next, error } = await searchParams;

  return (
    <>
      <h1 className="text-[26px] font-extrabold tracking-[-0.02em]">Welcome back</h1>
      <p className="mt-1.5 mb-6 text-sm text-muted">Sign in to your workspace.</p>
      <AuthForm
        mode="login"
        action={signIn}
        next={safeRedirectPath(next)}
        initialError={error ? ERRORS[error] : undefined}
      />
    </>
  );
}
