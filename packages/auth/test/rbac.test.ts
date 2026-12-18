import { describe, expect, it } from "vitest";
import { AuthPolicyError, requireActiveWritableWorkspace } from "../src/rbac.js";

describe("requireActiveWritableWorkspace", () => {
  const tenant = (workspaceStatus: "active" | "past_due" | "read_only" | "suspended") => ({
    workspaceId: "w",
    workspaceSlug: "w",
    workspaceStatus,
    userId: "u1",
    role: "agency_owner" as const,
    isPlatformAdmin: false,
    clientId: null,
    allowedProjectIds: [],
  });

  it("lets active and past_due workspaces write", () => {
    expect(() => requireActiveWritableWorkspace(tenant("active"))).not.toThrow();
    expect(() => requireActiveWritableWorkspace(tenant("past_due"))).not.toThrow();
  });

  it("refuses read_only with WORKSPACE_READ_ONLY and suspended with WORKSPACE_SUSPENDED", () => {
    expect(() => requireActiveWritableWorkspace(tenant("read_only"))).toThrow(
      expect.objectContaining({ code: "WORKSPACE_READ_ONLY" }),
    );
    expect(() => requireActiveWritableWorkspace(tenant("suspended"))).toThrow(AuthPolicyError);
    expect(() => requireActiveWritableWorkspace(tenant("suspended"))).toThrow(
      expect.objectContaining({ code: "WORKSPACE_SUSPENDED" }),
    );
  });
});
