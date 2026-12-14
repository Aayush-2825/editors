import { describe, expect, it } from "vitest";
import { allowedActions, toPerm } from "./allowed-actions.js";
import { IDS, ctxFor, editor, platformAdmin, pm, version, type World } from "./testing/fixtures.js";

/** §5.10's version: Ed (editor) uploaded it and requested review; Priya (PM) is an assigned reviewer. */
const example = (w: World) => {
  w.versions[0]!.uploadedBy = IDS.editor;
  w.requests[0]!.requestedBy = IDS.editor;
};

describe("allowedActions on GET /versions/{id} (§5.10)", () => {
  it("gives the assigned PM who did not upload every action of the example", () => {
    const { actions } = allowedActions(ctxFor(pm(), example), version());
    expect(actions).toEqual(
      expect.arrayContaining(["view", "comment", "comment_internal", "resolve", "approve", "request_changes", "download"]),
    );
    // Beyond the example, the review-request and task tables let a PM cancel,
    // amend and set client visibility (raised in the A5.1 PR).
    expect([...actions].sort()).toEqual(
      [
        "amend_reviewers",
        "approve",
        "cancel_request",
        "comment",
        "comment_internal",
        "download",
        "request_changes",
        "resolve",
        "set_client_visible",
        "view",
      ].sort(),
    );
  });

  it("gives the uploading editor the example's actions and never a decision", () => {
    const { actions, denied } = allowedActions(ctxFor(editor(), example), version());
    expect(actions).toEqual(
      expect.arrayContaining(["view", "comment", "comment_internal", "resolve", "download", "cancel_request"]),
    );
    expect(actions).not.toContain("approve");
    expect(actions).not.toContain("request_changes");
    expect(denied.approve).toBe("role");
    // The requester may amend reviewers (§4.2); the example omits it (raised in the PR).
    expect([...actions].sort()).toEqual(
      ["amend_reviewers", "cancel_request", "comment", "comment_internal", "download", "resolve", "view"].sort(),
    );
  });
});

describe("toPerm", () => {
  it("echoes rowVersion and keeps only disabled-with-tooltip reasons", () => {
    const perm = toPerm(allowedActions(ctxFor(editor(), example), version()), 7);
    expect(perm.rowVersion).toBe(7);
    // request_review_internal is the only state-denied action: a request is already open.
    expect(perm.denied).toEqual({ request_review_internal: "state" });
  });

  it("shows read-only actions disabled and hides the rest", () => {
    const perm = toPerm(
      allowedActions(
        ctxFor(pm(), (w) => {
          example(w);
          w.workspace.status = "read_only";
        }),
        version(),
      ),
      3,
    );
    expect(perm.actions.sort()).toEqual(["download", "view"]);
    expect(perm.denied?.approve).toBe("read_only");
    expect(perm.denied?.comment).toBe("read_only");
  });

  it("omits `denied` when nothing is disabled", () => {
    expect(toPerm(allowedActions(ctxFor(platformAdmin()), version()), 1)).toEqual({ actions: [], rowVersion: 1 });
  });
});
