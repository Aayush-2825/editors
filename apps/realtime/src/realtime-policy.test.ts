import { describe, expect, it } from "vitest";
import { canWriteWorkspaceRealtime } from "./realtime-policy.js";

describe("realtime workspace write policy", () => {
  it("allows chat writes only while the workspace is writable", () => {
    expect(canWriteWorkspaceRealtime("active")).toBe(true);
    expect(canWriteWorkspaceRealtime("past_due")).toBe(true);
    expect(canWriteWorkspaceRealtime("unknown")).toBe(false);
    expect(canWriteWorkspaceRealtime("read_only")).toBe(false);
    expect(canWriteWorkspaceRealtime("suspended")).toBe(false);
    expect(canWriteWorkspaceRealtime(undefined)).toBe(false);
  });
});
