"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import type { AuthFormState } from "./actions";

interface AuthFormProps {
  mode: "login" | "signup";
  action: (state: AuthFormState, formData: FormData) => Promise<AuthFormState>;
  next?: string;
  initialError?: string;
}

export function AuthForm({ mode, action, next, initialError }: AuthFormProps) {
  const [state, formAction, pending] = useActionState(action, { error: initialError });
  const isSignup = mode === "signup";

  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      {next && <input type="hidden" name="next" value={next} />}

      {isSignup && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="fullName">Name</Label>
          <Input
            id="fullName"
            name="fullName"
            autoComplete="name"
            defaultValue={state.fullName}
            required
          />
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          defaultValue={state.email}
          required
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          minLength={8}
          autoComplete={isSignup ? "new-password" : "current-password"}
          required
        />
      </div>

      {state.error && (
        <p
          role="alert"
          className="rounded-[14px] border border-danger/25 bg-danger/10 px-3.5 py-2.5 text-sm font-medium text-danger"
        >
          {state.error}
        </p>
      )}
      {state.message && (
        <p
          role="status"
          className="rounded-[14px] border border-success/25 bg-success/10 px-3.5 py-2.5 text-sm font-medium text-success"
        >
          {state.message}
        </p>
      )}

      <Button type="submit" size="lg" disabled={pending} className="mt-2 w-full">
        {pending ? "Please wait…" : isSignup ? "Create account" : "Sign in"}
      </Button>

      <p className="text-center text-sm text-muted">
        {isSignup ? "Already have an account? " : "New to Imagineer Labs? "}
        <Link
          href={isSignup ? "/login" : "/signup"}
          className="font-semibold text-orange-600 hover:text-orange-500"
        >
          {isSignup ? "Sign in" : "Create an account"}
        </Link>
      </p>
    </form>
  );
}
