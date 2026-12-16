import { describe, expect, it } from "vitest";
import type { Actor } from "../actor.js";
import { seatEligible } from "./seat-eligibility.js";

const member = (role: "agency_owner" | "project_manager" | "editor" | "scriptwriter", userId = "u1"): Actor => ({
  kind: "member",
  userId,
  workspaceId: "w",
  role,
  epoch: 0,
});
const client: Actor = { kind: "client", userId: "c1", workspaceId: "w", clientId: "cl", epoch: 0 };
const base = { projectId: "p1", projectClientId: "cl", uploadedBy: "up", grantedProjectIds: new Set(["p1"]) };

describe("seatEligible", () => {
  it("internal stage: owner and PM, never the uploader", () => {
    expect(seatEligible({ ...base, actor: member("project_manager"), stage: "internal" })).toBe(true);
    expect(seatEligible({ ...base, actor: member("agency_owner"), stage: "internal" })).toBe(true);
    expect(seatEligible({ ...base, actor: member("project_manager", "up"), stage: "internal" })).toBe(false);
  });

  it("a demoted member is ineligible", () => {
    expect(seatEligible({ ...base, actor: member("editor"), stage: "internal" })).toBe(false);
    expect(seatEligible({ ...base, actor: member("scriptwriter"), stage: "internal" })).toBe(false);
  });

  it("client stage: a client with a grant", () => {
    expect(seatEligible({ ...base, actor: client, stage: "client" })).toBe(true);
    expect(seatEligible({ ...base, actor: client, stage: "client", grantedProjectIds: new Set() })).toBe(false);
    expect(seatEligible({ ...base, actor: client, stage: "internal" })).toBe(false);
  });

  it("client stage: the project must belong to the client's own organisation, and the uploader never decides", () => {
    expect(seatEligible({ ...base, actor: client, stage: "client", projectClientId: "other" })).toBe(false);
    expect(seatEligible({ ...base, actor: client, stage: "client", projectClientId: null })).toBe(false);
    expect(seatEligible({ ...base, actor: client, stage: "client", uploadedBy: "c1" })).toBe(false);
  });

  it("a removed holder is ineligible", () => {
    expect(seatEligible({ ...base, actor: null, stage: "internal" })).toBe(false);
  });
});
