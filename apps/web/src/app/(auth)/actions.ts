"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { safeRedirectPath } from "@/config/routes";
import { getPublicEnv } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";

export interface AuthFormState {
  error?: string;
  message?: string;
  /** Echoed back so the field survives React's automatic form reset. */
  email?: string;
  fullName?: string;
}

const credentialsSchema = z.object({
  email: z.email("Enter a valid email address."),
  password: z.string().min(8, "Password must be at least 8 characters."),
});

const signUpSchema = credentialsSchema.extend({
  fullName: z.string().trim().min(1, "Enter your name.").max(120),
});

const NOT_CONFIGURED: AuthFormState = {
  error: "Authentication is not configured yet. See docs/SETUP.md.",
};

export async function signIn(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  if (!getPublicEnv()) return NOT_CONFIGURED;

  const parsed = credentialsSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  const email = formData.get("email")?.toString() ?? "";
  if (!parsed.success) return { error: parsed.error.issues[0]?.message, email };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { error: "Invalid email or password.", email };

  redirect(safeRedirectPath(formData.get("next")?.toString()));
}

export async function signUp(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const env = getPublicEnv();
  if (!env) return NOT_CONFIGURED;

  const parsed = signUpSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    fullName: formData.get("fullName"),
  });
  const echo = {
    email: formData.get("email")?.toString() ?? "",
    fullName: formData.get("fullName")?.toString() ?? "",
  };
  if (!parsed.success) return { error: parsed.error.issues[0]?.message, ...echo };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      data: { full_name: parsed.data.fullName },
      emailRedirectTo: `${env.NEXT_PUBLIC_SITE_URL}/auth/callback`,
    },
  });
  if (error) return { error: error.message, ...echo };

  if (data.session) redirect("/dashboard");
  return { message: "Check your inbox to confirm your email address." };
}
