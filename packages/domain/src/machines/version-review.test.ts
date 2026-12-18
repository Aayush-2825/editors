import { describe, expect, it } from "vitest";
import { SYSTEM_ACTOR, userActor } from "../actors.js";
import { InvalidTransitionError, SystemTransitionError } from "../errors.js";
import { VERSION_PROCESSING_STATUSES } from "./version-processing.js";
import {
  versionReturnCommand,
  versionReviewMachine,
  type VersionReviewCommand,
  type VersionReviewContext,
  type VersionReviewStatus,
} from "./version-review.js";

const run = (from: VersionReviewStatus, command: VersionReviewCommand, context?: VersionReviewContext) =>
  versionReviewMachine.transition({ from, command, actor: SYSTEM_ACTOR, context });

const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof InvalidTransitionError) return error.reason;
    throw error;
  }
  return "no error";
};

describe("version review", () => {
  it("enters in_review only when processing is ready", () => {
    for (const processingStatus of VERSION_PROCESSING_STATUSES) {
      const attempt = () => run("draft", "open_internal_review", { processingStatus });
      if (processingStatus === "ready") expect(attempt().to).toBe("in_review");
      else expect(reason(attempt)).toBe("version_not_ready");
    }
    expect(reason(() => run("draft", "open_internal_review"))).toBe("version_not_ready");
  });

  it("opens client review from internal_approved, or from draft only when D2 is off", () => {
    expect(run("internal_approved", "open_client_review", { processingStatus: "ready" }).to).toBe(
      "in_review",
    );
    expect(
      reason(() =>
        run("draft", "open_client_review", { processingStatus: "ready", requireInternalReview: true }),
      ),
    ).toBe("internal_review_required");
    expect(
      run("draft", "open_client_review", { processingStatus: "ready", requireInternalReview: false })
        .to,
    ).toBe("in_review");
    expect(
      reason(() =>
        run("draft", "open_client_review", { processingStatus: "failed", requireInternalReview: false }),
      ),
    ).toBe("version_not_ready");
  });

  it("only a final approval sets terminal approved", () => {
    expect(run("in_review", "approve_final", { isFinal: true }).to).toBe("approved");
    expect(reason(() => run("in_review", "approve_final", { isFinal: false }))).toBe(
      "request_not_final",
    );
  });

  it("a non-final internal approval sets internal_approved", () => {
    expect(run("in_review", "approve_internal", { stage: "internal", isFinal: false }).to).toBe(
      "internal_approved",
    );
    expect(reason(() => run("in_review", "approve_internal", { stage: "internal", isFinal: true }))).toBe(
      "not_a_non_final_internal_request",
    );
    expect(reason(() => run("in_review", "approve_internal", { stage: "client", isFinal: false }))).toBe(
      "not_a_non_final_internal_request",
    );
  });

  it("cancel or expiry returns the version to its status before the request", () => {
    expect(run("in_review", versionReturnCommand("draft"), { statusBefore: "draft" }).to).toBe("draft");
    expect(
      run("in_review", versionReturnCommand("internal_approved"), { statusBefore: "internal_approved" })
        .to,
    ).toBe("internal_approved");
    expect(reason(() => run("in_review", "return_to_draft", { statusBefore: "internal_approved" }))).toBe(
      "status_before_not_draft",
    );
    expect(() => versionReturnCommand("approved")).toThrow();
  });

  it("changes_requested is left only by supersede", () => {
    expect(versionReviewMachine.allowedCommands("changes_requested", SYSTEM_ACTOR)).toEqual([
      "supersede",
    ]);
    expect(run("changes_requested", "supersede").to).toBe("superseded");
    expect(() => run("changes_requested", "open_internal_review", { processingStatus: "ready" })).toThrow(
      InvalidTransitionError,
    );
  });

  it("no person moves a review status directly", () => {
    const pm = userActor("pm-1", ["pm", "owner"]);
    expect(versionReviewMachine.allowedCommands("in_review", pm)).toEqual([]);
    expect(() =>
      versionReviewMachine.transition({ from: "in_review", command: "approve_final", actor: pm, context: { isFinal: true } }),
    ).toThrow(SystemTransitionError);
  });
});
