import { render, screen } from "@testing-library/react";
import { usePathname } from "next/navigation";
import { describe, expect, it, vi } from "vitest";
import { SidebarNav } from "./sidebar-nav";

describe("SidebarNav", () => {
  it("highlights the current route", () => {
    vi.mocked(usePathname).mockReturnValue("/projects/123");
    render(<SidebarNav />);
    expect(screen.getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("aria-current");
  });

  it("links to every studio area, including the AI Director", () => {
    render(<SidebarNav />);
    expect(screen.getByRole("link", { name: "Renders" })).toHaveAttribute("href", "/renders");
    expect(screen.getByRole("link", { name: "AI Director" })).toHaveAttribute("href", "/director");
  });
});
