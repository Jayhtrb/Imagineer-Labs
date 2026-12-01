import {
  Clapperboard,
  FolderKanban,
  Images,
  LayoutDashboard,
  PlugZap,
  Settings,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Shown as a badge; items marked `comingSoon` are rendered disabled. */
  comingSoon?: boolean;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    title: "Studio",
    items: [
      { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
      { label: "Projects", href: "/projects", icon: FolderKanban },
      { label: "Assets", href: "/assets", icon: Images },
      { label: "Renders", href: "/renders", icon: Clapperboard, comingSoon: true },
    ],
  },
  {
    title: "Workspace",
    items: [
      { label: "API Hub", href: "/api-hub", icon: PlugZap },
      { label: "Team", href: "/team", icon: Users },
      { label: "Settings", href: "/settings", icon: Settings },
    ],
  },
];

export function isNavItemActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
