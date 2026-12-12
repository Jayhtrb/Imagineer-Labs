"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isNavItemActive, NAV_SECTIONS } from "@/config/navigation";
import { cn } from "@/lib/utils";

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();

  return (
    <nav aria-label="Main" className="flex flex-col gap-6">
      {NAV_SECTIONS.map((section) => (
        <div key={section.title} className="flex flex-col gap-1">
          <p className="px-3 pb-1 text-[11px] font-semibold tracking-[0.08em] text-subtle uppercase">
            {section.title}
          </p>
          <ul className="flex flex-col gap-0.5">
            {section.items.map((item) => {
              const Icon = item.icon;
              const active = isNavItemActive(pathname, item.href);

              if (item.comingSoon) {
                return (
                  <li key={item.href}>
                    <span
                      aria-disabled="true"
                      className="flex h-9 cursor-not-allowed items-center gap-3 rounded-md px-3 text-sm text-graphite-500"
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                      <span className="flex-1">{item.label}</span>
                      <span className="rounded-full border border-purple-500/30 bg-purple-500/10 px-1.5 py-px text-[10px] font-medium text-purple-300">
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
                      "group relative flex h-9 items-center gap-3 rounded-md px-3 text-sm transition-colors",
                      active
                        ? "bg-white/10 text-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.14)]"
                        : "text-muted hover:bg-white/[0.06] hover:text-foreground",
                    )}
                  >
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-brand-gradient"
                      />
                    )}
                    <Icon
                      className={cn(
                        "h-4 w-4 transition-colors",
                        active ? "text-orange-400" : "text-subtle group-hover:text-muted",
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
