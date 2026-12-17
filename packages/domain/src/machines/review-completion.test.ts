import { describe, expect, it } from "vitest";
import { completionPlan, toDomainRule } from "./review-completion.js";

describe("completionPlan", () => {
  it("final approval is terminal", () => {
    expect(completionPlan({ outcome: "approved", stage: "client", isFinal: true })).toEqual({
      requestCommand: "complete_approved",
      versionCommand: "approve_final",
      taskEffect: "recompute",
    });
    expect(completionPlan({ outcome: "approved", stage: "internal", isFinal: true }).versionCommand).toBe(
      "approve_final",
    );
  });

  it("a non-final internal approval is internal_approved", () => {
    expect(completionPlan({ outcome: "approved", stage: "internal", isFinal: false }).versionCommand).toBe(
      "approve_internal",
    );
  });

  it("changes requested never recomputes", () => {
    for (const stage of ["internal", "client"] as const) {
      expect(completionPlan({ outcome: "changes_requested", stage, isFinal: stage === "client" })).toEqual({
        requestCommand: "complete_changes_requested",
        versionCommand: "request_changes",
        taskEffect: "request_changes",
      });
    }
  });

  it("refuses a non-final client request", () => {
    expect(() => completionPlan({ outcome: "approved", stage: "client", isFinal: false })).toThrow();
  });
});

describe("toDomainRule", () => {
  it("maps the stored value", () => {
    expect(toDomainRule("any")).toBe("ANY");
    expect(toDomainRule("all")).toBe("ALL");
  });
});
