import { describe, expect, it } from "vitest";
import {
  expectedRowVersionSchema,
  isWorkspaceReadable,
  isWorkspaceWritable,
  WORKSPACE_STATUSES,
} from "./statuses.js";

describe("workspace status predicates", () => {
  it("lists the four billing states", () => {
    expect(WORKSPACE_STATUSES).toEqual(["active", "past_due", "read_only", "suspended"]);
  });

  it("keeps active and past_due writable", () => {
    expect(WORKSPACE_STATUSES.filter(isWorkspaceWritable)).toEqual(["active", "past_due"]);
  });

  it("keeps everything but suspended readable", () => {
    expect(WORKSPACE_STATUSES.filter(isWorkspaceReadable)).toEqual([
      "active",
      "past_due",
      "read_only",
    ]);
  });
});

describe("expectedRowVersionSchema", () => {
  it("accepts non-negative integers only", () => {
    expect(expectedRowVersionSchema.parse(0)).toBe(0);
    expect(expectedRowVersionSchema.parse(7)).toBe(7);
    for (const bad of [-1, 1.5, "1", null]) {
      expect(expectedRowVersionSchema.safeParse(bad).success).toBe(false);
    }
  });
});
