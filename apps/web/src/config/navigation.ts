import {
  Clapperboard,
  Flame,
  FolderKanban,
  Images,
  LayoutDashboard,
  Library,
  MonitorPlay,
  Plug,
  PlugZap,
  ScanSearch,
  Settings,
  BrainCircuit,
  Boxes,
  Layers,
  Sparkles,
  Tv,
  Users,
  Video,
  Workflow,
  Wrench,
  Zap,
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
      { label: "Quick Reel", href: "/quick-reel", icon: Zap },
      { label: "Projects", href: "/projects", icon: FolderKanban },
      { label: "Assets", href: "/assets", icon: Images },
      { label: "Renders", href: "/renders", icon: Clapperboard },
      { label: "Explainer Studio", href: "/explainer", icon: MonitorPlay },
      { label: "Cinematic Studio", href: "/cinematic", icon: Video },
      { label: "AI Browser Studio", href: "/studio/browser", icon: MonitorPlay },
      { label: "Video Tools", href: "/video-tools", icon: Wrench },
      { label: "AI Director", href: "/director", icon: Sparkles },
      { label: "Video Analyzer", href: "/analyzer", icon: ScanSearch },
      { label: "Absorb skill", href: "/absorb", icon: BrainCircuit },
      { label: "Skills", href: "/skills", icon: Library },
      { label: "Virality Lab", href: "/virality", icon: Flame },
    ],
  },
  {
    title: "Production",
    items: [
      { label: "Productions", href: "/productions", icon: Workflow },
      { label: "Blueprints", href: "/blueprints", icon: Layers },
      { label: "Capabilities", href: "/capabilities", icon: Boxes },
      { label: "Channels", href: "/channels", icon: Tv },
    ],
  },
  {
    title: "Workspace",
    items: [
      { label: "API Hub", href: "/api-hub", icon: PlugZap },
      { label: "Connectors", href: "/connectors", icon: Plug },
      { label: "Team", href: "/team", icon: Users },
      { label: "Settings", href: "/settings", icon: Settings },
    ],
  },
];

export function isNavItemActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
