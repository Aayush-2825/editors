/**
 * Pins each transition table to ARCHITECTURE §4 (v1.3) and the A3.1
 * decisions, written out by hand so a table edit fails here until the
 * document agrees.
 */
import { describe, expect, it } from "vitest";
import type { AnyMachine } from "../machine.js";
import { MACHINES } from "./index.js";

function rows(machine: AnyMachine): string[] {
  return machine.transitions
    .map((row) => `${row.from} -> ${row.to} : ${row.command} [${[...row.actors].sort().join(",")}]`)
    .sort();
}

const pin = (lines: string[]) => [...lines].sort();

describe("transition tables", () => {
  it("version processing (§4.1)", () => {
    expect(rows(MACHINES.versionProcessing)).toEqual(
      pin([
        "uploading -> processing : start_processing [system]",
        "processing -> ready : mark_ready [system]",
        "processing -> failed : mark_failed [system]",
        "failed -> processing : retry [owner,pm,system]",
        "uploading -> trashed : trash [owner,pm]",
        "processing -> trashed : trash [owner,pm]",
        "ready -> trashed : trash [owner,pm]",
        "failed -> trashed : trash [owner,pm]",
      ]),
    );
  });

  it("version review (§4.1)", () => {
    expect(rows(MACHINES.versionReview)).toEqual(
      pin([
        "draft -> in_review : open_internal_review [system]",
        "internal_approved -> in_review : open_client_review [system]",
        "draft -> in_review : open_client_review [system]",
        "in_review -> approved : approve_final [system]",
        "in_review -> internal_approved : approve_internal [system]",
        "in_review -> changes_requested : request_changes [system]",
        "in_review -> draft : return_to_draft [system]",
        "in_review -> internal_approved : return_to_internal_approved [system]",
        "draft -> superseded : supersede [system]",
        "in_review -> superseded : supersede [system]",
        "changes_requested -> superseded : supersede [system]",
        "internal_approved -> superseded : supersede [system]",
      ]),
    );
  });

  it("review request (§4.2)", () => {
    expect(rows(MACHINES.reviewRequest)).toEqual(
      pin([
        "open -> approved : complete_approved [system]",
        "open -> changes_requested : complete_changes_requested [system]",
        "open -> cancelled : cancel [owner,pm,requester]",
        "open -> superseded : supersede [system]",
        "open -> expired : expire [system]",
        "open -> open : amend_reviewers [owner,pm,requester]",
      ]),
    );
  });

  it("task (§4.3, plus the recompute rows and restore)", () => {
    expect(rows(MACHINES.task)).toEqual(
      pin([
        "backlog -> in_progress : start [assignee,owner,pm,system]",
        "in_progress -> in_review : open_review [system]",
        "changes_requested -> in_review : open_review [system]",
        "approved -> in_review : open_review [system]",
        "in_review -> changes_requested : request_changes [system]",
        "changes_requested -> in_progress : resume [assignee,owner,pm,system]",
        "in_review -> in_progress : return_to_progress [system]",
        "approved -> in_progress : return_to_progress [system]",
        "in_review -> approved : approve [system]",
        "in_progress -> approved : approve [system]",
        "changes_requested -> approved : approve [system]",
        "approved -> delivered : deliver [owner,pm]",
        "delivered -> in_progress : reopen [owner,pm]",
        "backlog -> archived : archive [owner,pm]",
        "in_progress -> archived : archive [owner,pm]",
        "in_review -> archived : archive [owner,pm]",
        "changes_requested -> archived : archive [owner,pm]",
        "approved -> archived : archive [owner,pm]",
        "delivered -> archived : archive [owner,pm]",
        "archived -> backlog : restore [owner,pm]",
      ]),
    );
  });

  it("share link (§4.4)", () => {
    expect(rows(MACHINES.shareLink)).toEqual(
      pin(["active -> revoked : revoke [owner,pm]", "active -> expired : expire [system]"]),
    );
  });

  it("notification (§4.4)", () => {
    expect(rows(MACHINES.notification)).toEqual(
      pin([
        "unread -> read : mark_read [recipient]",
        "read -> unread : mark_unread [recipient]",
        "unread -> archived : archive [recipient]",
        "read -> archived : archive [recipient]",
      ]),
    );
  });

  it("payout request (§4.4, D13)", () => {
    expect(rows(MACHINES.payoutRequest)).toEqual(
      pin([
        "pending -> approved : approve [owner]",
        "approved -> paid : mark_paid [owner]",
        "pending -> rejected : reject [owner]",
        "pending -> cancelled : cancel [requester]",
      ]),
    );
  });

  it("workspace billing (§4.4)", () => {
    expect(rows(MACHINES.workspaceBilling)).toEqual(
      pin([
        "active -> past_due : mark_past_due [platform_admin,system]",
        "past_due -> read_only : lock [platform_admin,system]",
        "past_due -> active : record_payment [platform_admin,system]",
        "read_only -> active : record_payment [platform_admin,system]",
        "active -> suspended : suspend [platform_admin]",
        "past_due -> suspended : suspend [platform_admin]",
        "read_only -> suspended : suspend [platform_admin]",
        "suspended -> active : unsuspend [platform_admin]",
        "active -> read_only : admin_lock [platform_admin]",
        "read_only -> read_only : admin_lock [platform_admin]",
      ]),
    );
  });

  it("asks for an audit entry on every manual move the document calls audited", () => {
    const audited = (machine: AnyMachine, command: string) =>
      machine.transitions.filter((row) => row.command === command).every((row) => row.effects.includes("audit"));
    expect(audited(MACHINES.task, "reopen")).toBe(true);
    expect(audited(MACHINES.task, "restore")).toBe(true);
    expect(audited(MACHINES.task, "archive")).toBe(true);
    expect(audited(MACHINES.reviewRequest, "amend_reviewers")).toBe(true);
    expect(audited(MACHINES.payoutRequest, "approve")).toBe(true);
    expect(audited(MACHINES.payoutRequest, "mark_paid")).toBe(true);
    expect(audited(MACHINES.workspaceBilling, "admin_lock")).toBe(true);
  });
});
