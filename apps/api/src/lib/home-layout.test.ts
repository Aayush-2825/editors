import type { Action } from "@repo/authz";
import { describe, expect, it } from "vitest";
import { homeLayout } from "./home-layout.js";

const types = (role: Parameters<typeof homeLayout>[0], denied: Action[] = []) =>
  homeLayout(role, (action) => !denied.includes(action)).map(([type]) => type);

describe("homeLayout", () => {
  it("leaves out each section whose action the reader lacks, whatever the role's layout names", () => {
    expect(types("agency_owner")).toContain("storage_meter");
    expect(types("agency_owner", ["view_billing"])).not.toContain("storage_meter");
    expect(types("agency_owner", ["view_team_workload"])).toEqual(["upload_cadence", "storage_meter"]);
    expect(types("editor")).toContain("my_earnings");
    expect(types("editor", ["view_payouts"])).not.toContain("my_earnings");
  });

  it("is empty for a role with no Home", () => {
    expect(types("client_reviewer")).toEqual([]);
  });
});
