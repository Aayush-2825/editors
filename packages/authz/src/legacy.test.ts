import type { WorkspaceRole } from "@repo/shared";
import { describe, expect, it } from "vitest";
import { resolveActorClasses } from "./legacy.js";

const ctx = (role: WorkspaceRole, isPlatformAdmin = false) => ({ userId: "u1", role, isPlatformAdmin });

describe("resolveActorClasses (legacy, until A5.3b)", () => {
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
