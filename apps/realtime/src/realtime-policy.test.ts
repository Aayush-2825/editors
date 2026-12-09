import { describe, expect, it } from "vitest";
import { canWriteWorkspaceRealtime } from "./realtime-policy.js";

describe("realtime workspace write policy", () => {
  it("allows chat writes only while the workspace is active", () => {
    expect(canWriteWorkspaceRealtime("active")).toBe(true);
    expect(canWriteWorkspaceRealtime("read_only")).toBe(false);
    expect(canWriteWorkspaceRealtime("suspended")).toBe(false);
    expect(canWriteWorkspaceRealtime(undefined)).toBe(false);
  });
});
