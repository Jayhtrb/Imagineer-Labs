import { describe, expect, it } from "vitest";
import { createWorkspaceSchema, slugifyWorkspaceName, WORKSPACE_SLUG_PATTERN } from "./workspace";

describe("slugifyWorkspaceName", () => {
  it("creates URL-safe slugs", () => {
    expect(slugifyWorkspaceName("Imagineer Labs")).toBe("imagineer-labs");
    expect(slugifyWorkspaceName("  Café & Studio!! ")).toBe("cafe-studio");
  });

  it("always produces a slug that passes validation", () => {
    for (const name of ["", "A", "ab", "x".repeat(120), "--weird--name--"]) {
      expect(slugifyWorkspaceName(name)).toMatch(WORKSPACE_SLUG_PATTERN);
    }
  });
});

describe("createWorkspaceSchema", () => {
  it("accepts valid input", () => {
    expect(createWorkspaceSchema.parse({ name: "Acme", slug: "acme" })).toEqual({
      name: "Acme",
      slug: "acme",
    });
  });

  it("rejects invalid slugs", () => {
    expect(createWorkspaceSchema.safeParse({ name: "Acme", slug: "-acme" }).success).toBe(false);
    expect(createWorkspaceSchema.safeParse({ name: "Acme", slug: "ac" }).success).toBe(false);
  });
});
