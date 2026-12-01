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

  it("renders coming-soon items as disabled, not links", () => {
    render(<SidebarNav />);
    expect(screen.getByRole("link", { name: "Renders" })).toHaveAttribute("href", "/renders");
    expect(screen.queryByRole("link", { name: /AI Director/ })).toBeNull();
    expect(screen.getByText("AI Director").closest("[aria-disabled]")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});
