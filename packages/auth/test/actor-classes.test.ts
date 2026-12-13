import type { WorkspaceRole } from "@repo/shared";
import { describe, expect, it } from "vitest";
import {
  AuthPolicyError,
  requireActiveWritableWorkspace,
  resolveActorClasses,
} from "../src/rbac.js";

const ctx = (role: WorkspaceRole, isPlatformAdmin = false) => ({ userId: "u1", role, isPlatformAdmin });

describe("resolveActorClasses", () => {
  it("maps workspace roles to domain classes", () => {
    expect(resolveActorClasses(ctx("agency_owner"))).toEqual(["owner"]);
    expect(resolveActorClasses(ctx("project_manager"))).toEqual(["pm"]);
    for (const role of ["editor", "scriptwriter", "client_reviewer"] as const) {
      expect(resolveActorClasses(ctx(role))).toEqual([]);
    }
  });

  it("adds assignee and requester only for the caller's own resource", () => {
    expect(resolveActorClasses(ctx("editor"), { assigneeId: "u1" })).toEqual(["assignee"]);
    expect(resolveActorClasses(ctx("editor"), { assigneeId: "u2" })).toEqual([]);
    expect(resolveActorClasses(ctx("editor"), { assigneeId: null })).toEqual([]);
    expect(resolveActorClasses(ctx("editor"), { requesterId: "u1" })).toEqual(["requester"]);
    expect(resolveActorClasses(ctx("agency_owner"), { requesterId: "u1" })).toEqual(["owner", "requester"]);
  });

  it("gives a platform admin inside a tenant only platform_admin", () => {
    expect(resolveActorClasses(ctx("platform_admin", true))).toEqual(["platform_admin"]);
    expect(resolveActorClasses(ctx("editor", true))).toEqual(["platform_admin"]);
  });
});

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
