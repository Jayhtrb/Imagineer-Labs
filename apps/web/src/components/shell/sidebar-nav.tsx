"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isNavItemActive, NAV_SECTIONS } from "@/config/navigation";
import { cn } from "@/lib/utils";

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();

  return (
    <nav aria-label="Main" className="flex flex-col gap-5">
      {NAV_SECTIONS.map((section) => (
        <div key={section.title} className="flex flex-col gap-1">
          <p className="px-3.5 pb-1.5 text-[10px] font-bold tracking-[0.16em] text-subtle uppercase">
            {section.title}
          </p>
          <ul className="flex flex-col gap-1">
            {section.items.map((item) => {
              const Icon = item.icon;
              const active = isNavItemActive(pathname, item.href);

              if (item.comingSoon) {
                return (
                  <li key={item.href}>
                    <span
                      aria-disabled="true"
                      className="flex h-10 cursor-not-allowed items-center gap-3 rounded-full px-3.5 text-sm font-medium text-subtle"
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                      <span className="flex-1">{item.label}</span>
                      <span className="rounded-full border border-purple-500/25 bg-purple-500/10 px-2 py-px text-[10px] font-bold text-purple-700">
                        Soon
                      </span>
                    </span>
                  </li>
                );
              }

              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group relative flex h-10 items-center gap-3 rounded-full px-3.5 text-sm font-semibold transition-all duration-150",
                      active
                        ? "bg-[linear-gradient(135deg,#ff9a3d_0%,#ff5a36_46%,#ff2f45_100%)] text-white shadow-[0_10px_20px_-10px_rgba(255,70,60,0.65),inset_0_1px_0_rgba(255,255,255,0.35)]"
                        : "text-muted hover:bg-white/75 hover:text-foreground hover:shadow-[4px_4px_10px_rgba(160,165,180,0.3),-4px_-4px_10px_rgba(255,255,255,0.85)]",
                    )}
                  >
                    <Icon
                      className={cn(
                        "h-4 w-4 transition-colors",
                        active ? "text-white" : "text-subtle group-hover:text-orange-600",
                      )}
                      aria-hidden="true"
                    />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
