import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/ui/logo";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-app-glow px-4 py-12">
      <Link href="/" className="mb-8" aria-label="Imagineer Labs home">
        <Logo />
      </Link>
      <div className="relative w-full max-w-sm overflow-hidden rounded-[28px] p-7 glass sm:p-8">
        <div className="absolute inset-x-0 top-0 h-1 bg-brand-gradient" aria-hidden="true" />
        {children}
      </div>
    </div>
  );
}
