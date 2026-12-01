import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/ui/logo";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-app-glow px-4 py-12">
      <Link href="/" className="mb-8" aria-label="Imagineer Labs home">
        <Logo />
      </Link>
      <div className="w-full max-w-sm rounded-xl border border-border bg-surface p-6 shadow-card sm:p-8">
        {children}
      </div>
    </div>
  );
}
