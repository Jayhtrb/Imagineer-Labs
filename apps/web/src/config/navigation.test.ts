import { describe, expect, it } from "vitest";
import { isNavItemActive, NAV_SECTIONS } from "./navigation";
import { isProtectedPath } from "./routes";

describe("navigation", () => {
  it("marks nested routes active", () => {
    expect(isNavItemActive("/projects/abc", "/projects")).toBe(true);
    expect(isNavItemActive("/projects", "/projects")).toBe(true);
    expect(isNavItemActive("/projectsx", "/projects")).toBe(false);
  });

  it("only links to protected app routes", () => {
    for (const item of NAV_SECTIONS.flatMap((section) => section.items)) {
      expect(isProtectedPath(item.href)).toBe(true);
    }
  });
});
