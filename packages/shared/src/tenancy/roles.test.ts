import { describe, expect, it } from "vitest";
import { hasRoleAtLeast, isWorkspaceRole, WORKSPACE_ROLES } from "./roles";

describe("workspace roles", () => {
  it("orders roles from least to most privileged", () => {
    expect(WORKSPACE_ROLES).toEqual(["viewer", "member", "admin", "owner"]);
  });

  it("compares role privilege", () => {
    expect(hasRoleAtLeast("owner", "admin")).toBe(true);
    expect(hasRoleAtLeast("admin", "admin")).toBe(true);
    expect(hasRoleAtLeast("member", "admin")).toBe(false);
    expect(hasRoleAtLeast("viewer", "member")).toBe(false);
  });

  it("guards unknown values", () => {
    expect(isWorkspaceRole("admin")).toBe(true);
    expect(isWorkspaceRole("superuser")).toBe(false);
    expect(isWorkspaceRole(undefined)).toBe(false);
  });
});
