import Link from "next/link";
import { buttonClassName } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-app-glow px-4 text-center">
      <p className="text-sm font-medium text-orange-600">404</p>
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="text-muted">The page you&apos;re looking for doesn&apos;t exist.</p>
      <Link href="/dashboard" className={buttonClassName({ variant: "secondary" })}>
        Back to dashboard
      </Link>
    </main>
  );
}
