import { describe, expect, it } from "vitest";
import { allowedActions, toPerm } from "./allowed-actions.js";
import { authorize } from "./authorize.js";
import { IDS, WS, ctxFor, editor, platformAdmin, pm, version, type World } from "./testing/fixtures.js";

/** §5.10's version: Ed (editor) uploaded it and requested review; Priya (PM) is an assigned reviewer. */
const example = (w: World) => {
  w.versions[0]!.uploadedBy = IDS.editor;
  w.requests[0]!.requestedBy = IDS.editor;
};

describe("allowedActions on GET /versions/{id} (§5.10, exact)", () => {
  const sorted = <T extends { actions: string[] }>(perm: T) => ({ ...perm, actions: [...perm.actions].sort() });

  it("matches the PM example: assigned reviewer, not uploader", () => {
    expect(sorted(toPerm(allowedActions(ctxFor(pm(), example), version()), 7))).toEqual(
      sorted({
        actions: [
          "view",
          "download",
          "comment",
          "comment_internal",
          "comment_client",
          "resolve",
          "set_client_visible",
          "cancel_request",
          "amend_reviewers",
          "approve",
          "request_changes",
          "set_download_access",
        ],
        denied: { request_review_internal: "state", request_review_client: "state", delete_version: "state" },
        rowVersion: 7,
      }),
    );
  });

  it("matches the editor example: uploaded and requested, never a decision", () => {
    const result = allowedActions(ctxFor(editor(), example), version());
    expect(result.denied.approve).toBe("role");
    expect(sorted(toPerm(result, 7))).toEqual(
      sorted({
        actions: ["view", "download", "comment", "comment_internal", "resolve", "cancel_request", "amend_reviewers"],
        denied: { request_review_internal: "state", delete_version: "state" },
        rowVersion: 7,
      }),
    );
  });
});

describe("a frozen `_perm` does not grow by the scripts (SCRIPTS-V2 §3)", () => {
  it("the workspace's own actions for scripts are asked for, never listed", () => {
    const { actions, denied } = allowedActions(ctxFor(pm()), { kind: "workspace", id: WS });
    for (const action of ["create_script", "manage_templates"] as const) {
      expect(authorize(ctxFor(pm()), { kind: "workspace", id: WS }, action)).toEqual({ allow: true });
      expect([...actions, ...Object.keys(denied)]).not.toContain(action);
    }
  });
});

describe("toPerm", () => {
  it("echoes rowVersion and keeps only disabled-with-tooltip reasons", () => {
    const perm = toPerm(allowedActions(ctxFor(editor(), example), version()), 7);
    expect(perm.rowVersion).toBe(7);
    // A request is open: no second one, and the version is kept, not deleted.
    expect(perm.denied).toEqual({ request_review_internal: "state", delete_version: "state" });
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
