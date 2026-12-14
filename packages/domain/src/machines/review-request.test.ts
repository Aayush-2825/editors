import { describe, expect, it } from "vitest";
import {
  completionCommand,
  evaluateRule,
  reviewRequestMachine,
  type ApprovalRule,
  type RuleDecision,
  type RuleReviewer,
} from "./review-request.js";
import { SYSTEM_ACTOR, userActor } from "../actors.js";

const reviewers = (...ids: string[]): RuleReviewer[] => ids.map((id) => ({ id, eligible: true }));
const approve = (reviewerId: string): RuleDecision => ({ reviewerId, decision: "approve" });
const changes = (reviewerId: string): RuleDecision => ({ reviewerId, decision: "request_changes" });

describe("evaluateRule: ANY", () => {
  const rule: ApprovalRule = "ANY";

  it("stays open with no decision", () => {
    expect(evaluateRule(rule, reviewers("a", "b"), [])).toEqual({
      outcome: "open",
      noEligibleReviewers: false,
    });
  });

  it("closes approved on the first approval", () => {
    expect(evaluateRule(rule, reviewers("a", "b"), [approve("a")]).outcome).toBe("approved");
  });

  it("closes changes_requested on the first request for changes", () => {
    expect(evaluateRule(rule, reviewers("a", "b"), [changes("b")]).outcome).toBe(
      "changes_requested",
    );
  });

  it("follows the first counted decision when several were recorded", () => {
    expect(evaluateRule(rule, reviewers("a", "b"), [changes("a"), approve("b")]).outcome).toBe(
      "changes_requested",
    );
    expect(evaluateRule(rule, reviewers("a", "b"), [approve("b"), changes("a")]).outcome).toBe(
      "approved",
    );
  });

  it("ignores decisions by ineligible reviewers and by people not assigned", () => {
    const list = [{ id: "a", eligible: false }, { id: "b", eligible: true }];
    expect(evaluateRule(rule, list, [approve("a")]).outcome).toBe("open");
    expect(evaluateRule(rule, list, [approve("stranger")]).outcome).toBe("open");
    expect(evaluateRule(rule, list, [approve("a"), changes("b")]).outcome).toBe(
      "changes_requested",
    );
  });

  it("stays open and flags the PM when no reviewer is eligible", () => {
    expect(evaluateRule(rule, [{ id: "a", eligible: false }], [approve("a")])).toEqual({
      outcome: "open",
      noEligibleReviewers: true,
    });
    expect(evaluateRule(rule, [], [])).toEqual({ outcome: "open", noEligibleReviewers: true });
  });
});

describe("evaluateRule: ALL", () => {
  const rule: ApprovalRule = "ALL";

  it("stays open until every eligible reviewer approves", () => {
    expect(evaluateRule(rule, reviewers("a", "b", "c"), [approve("a"), approve("b")]).outcome).toBe(
      "open",
    );
    expect(
      evaluateRule(rule, reviewers("a", "b", "c"), [approve("a"), approve("b"), approve("c")])
        .outcome,
    ).toBe("approved");
  });

  it("closes changes_requested on any request for changes, at once", () => {
    expect(evaluateRule(rule, reviewers("a", "b"), [approve("a"), changes("b")]).outcome).toBe(
      "changes_requested",
    );
    expect(evaluateRule(rule, reviewers("a", "b"), [changes("a")]).outcome).toBe(
      "changes_requested",
    );
  });

  it("recomputes over eligible reviewers only", () => {
    const list = [
      { id: "a", eligible: true },
      { id: "b", eligible: false },
    ];
    expect(evaluateRule(rule, list, [approve("a")]).outcome).toBe("approved");
    expect(evaluateRule(rule, list, [changes("b"), approve("a")]).outcome).toBe("approved");
  });

  it("stays open and flags the PM when no reviewer is eligible", () => {
    const list = [{ id: "a", eligible: false }];
    expect(evaluateRule(rule, list, [approve("a")])).toEqual({
      outcome: "open",
      noEligibleReviewers: true,
    });
  });
});

describe("completionCommand", () => {
  it("maps each outcome to the request command the system runs", () => {
    expect(completionCommand("open")).toBeNull();
    for (const outcome of ["approved", "changes_requested"] as const) {
      const command = completionCommand(outcome);
      expect(command).not.toBeNull();
      const result = reviewRequestMachine.transition({
        from: "open",
        command: command!,
        actor: SYSTEM_ACTOR,
      });
      expect(result.to).toBe(outcome);
      expect(result.effects).toContain("recompute_task");
    }
  });
});

describe("amend_reviewers (§4.2, Q9)", () => {
  it("lets the requester, a PM or an owner add reviewers to an open request", () => {
    for (const actorClass of ["requester", "pm", "owner"] as const) {
      const actor = userActor(`user-${actorClass}`, [actorClass]);
      expect(reviewRequestMachine.allowedCommands("open", actor)).toContain("amend_reviewers");
    }
  });

  it("refuses reviewers, assignees and platform admins", () => {
    for (const actorClass of ["reviewer", "assignee", "platform_admin"] as const) {
      const actor = userActor(`user-${actorClass}`, [actorClass]);
      expect(reviewRequestMachine.allowedCommands("open", actor)).not.toContain("amend_reviewers");
    }
  });
});
