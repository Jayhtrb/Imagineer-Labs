import type { Metadata } from "next";
import { signUp } from "../actions";
import { AuthForm } from "../auth-form";

export const metadata: Metadata = { title: "Create account" };

export default function SignupPage() {
  return (
    <>
      <h1 className="text-[26px] font-extrabold tracking-[-0.02em]">Create your account</h1>
      <p className="mt-1.5 mb-6 text-sm text-muted">A personal workspace is created for you.</p>
      <AuthForm mode="signup" action={signUp} />
    </>
  );
}
