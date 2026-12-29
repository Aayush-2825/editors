import { MACHINES } from "@repo/domain";
import { describe, expect, it } from "vitest";
import { RESOURCE_ACTIONS, RESOURCE_KINDS, httpDenial, type Action, type Decision } from "./actions.js";
import { authorize } from "./authorize.js";
import { isPolicyContextStale } from "./policy-context.js";
import { READ_ONLY_ALLOWED } from "./rules/read-only.js";
import {
  IDS,
  WS,
  client,
  comment,
  ctxFor,
  deliverable,
  editor,
  guest,
  member,
  openRequest,
  otherEditor,
  owner,
  payout,
  platformAdmin,
  pm,
  project,
  request,
  script,
  scriptVersion,
  scriptwriter,
  shareLink,
  system,
  task,
  version,
  type World,
} from "./testing/fixtures.js";

const allow: Decision = { allow: true };
const denied = (reason: string, status: 403 | 404 = 403) => ({ allow: false, status, reason });
/** A `state` denial with a domain code: 409 over HTTP (Q3). */
const conflict = (code: string) => ({ allow: false, status: 403, reason: "state", code });

/** r-1 becomes a client-stage request with Gina (guest) and Carla (client) on it. */
function clientStage(w: World): void {
  const r = openRequest(w);
  r.stage = "client";
  r.reviewers.push(
    { id: "s-guest", userId: null, guestEmail: IDS.guestEmail, state: "pending" },
    { id: "s-client", userId: IDS.client, guestEmail: null, state: "pending" },
  );
}

describe("separation of duties (§5.5)", () => {
  it("lets an assigned PM who did not upload decide", () => {
    expect(authorize(ctxFor(pm()), version(), "approve")).toEqual(allow);
    expect(authorize(ctxFor(pm()), version(), "request_changes")).toEqual(allow);
  });

  it("never lets the uploader decide, even a PM on the reviewer list", () => {
    const ctx = ctxFor(pm(), (w) => {
      w.versions[0]!.uploadedBy = IDS.pm;
    });
    expect(authorize(ctx, version(), "approve")).toEqual(denied("separation_of_duties"));
  });

  it("never lets editors or scriptwriters decide, whatever a reviewer row says", () => {
    for (const actor of [editor(), scriptwriter()]) {
      const ctx = ctxFor(actor, (w) => {
        openRequest(w).reviewers.push({ id: "s-x", userId: actor.userId, guestEmail: null, state: "pending" });
        w.versions[0]!.uploadedBy = IDS.pm;
      });
      expect(authorize(ctx, version(), "approve")).toEqual(denied("role"));
    }
  });

  it("requires an eligible seat on the open request", () => {
    const off = ctxFor(pm(), (w) => {
      openRequest(w).reviewers = [];
    });
    expect(authorize(off, version(), "approve")).toEqual(denied("not_assigned_reviewer"));
    const ineligible = ctxFor(pm(), (w) => {
      openRequest(w).reviewers[0]!.state = "ineligible";
    });
    expect(authorize(ineligible, version(), "approve")).toEqual(denied("not_assigned_reviewer"));
    const decided = ctxFor(pm(), (w) => {
      openRequest(w).reviewers[0]!.state = "approved";
    });
    expect(authorize(decided, version(), "approve")).toEqual(conflict("ALREADY_DECIDED"));
    const closed = ctxFor(pm(), (w) => {
      openRequest(w).status = "approved";
    });
    expect(authorize(closed, version(), "approve")).toEqual(denied("not_found", 404));
  });

  it("keeps share links, client visibility and audience with owners and PMs (§5.5 #2, #4)", () => {
    for (const actor of [editor(), scriptwriter()]) {
      const ctx = ctxFor(actor);
      expect(authorize(ctx, deliverable(), "share_link_create")).toEqual(denied("role"));
      expect(authorize(ctx, version(), "set_client_visible")).toEqual(denied("role"));
      expect(authorize(ctx, comment("c-client"), "change_audience")).toEqual(denied("role"));
      expect(authorize(ctx, deliverable(), "deliver")).toEqual(denied("role"));
      expect(authorize(ctx, version(), "request_review_client")).toEqual(denied("role"));
    }
    for (const actor of [owner(), pm()]) {
      const ctx = ctxFor(actor);
      expect(authorize(ctx, deliverable(), "share_link_create")).toEqual(allow);
      expect(authorize(ctx, version(), "set_client_visible")).toEqual(allow);
      expect(authorize(ctx, comment("c-client"), "change_audience")).toEqual(allow);
    }
  });

  it("settles payouts by owner only, self-settling only as the sole owner (D13)", () => {
    expect(authorize(ctxFor(owner()), payout(), "payout_settle")).toEqual(allow);
    expect(authorize(ctxFor(pm()), payout(), "payout_settle")).toEqual(denied("role"));
    expect(authorize(ctxFor(editor()), payout(), "payout_settle")).toEqual(denied("role"));
    const self = (owners: string[]) =>
      ctxFor(owner(), (w) => {
        w.payouts[0]!.requesterId = IDS.owner;
        w.workspace.ownerUserIds = owners;
      });
    expect(authorize(self([IDS.owner]), payout(), "payout_settle")).toEqual(allow);
    expect(authorize(self([IDS.owner, "u-other-owner"]), payout(), "payout_settle")).toEqual(
      denied("separation_of_duties"),
    );
    const paid = ctxFor(owner(), (w) => {
      w.payouts[0]!.status = "paid";
    });
    expect(authorize(paid, payout(), "payout_settle")).toEqual(conflict("INVALID_TRANSITION"));
  });
});

describe("requesting review (§5.6, §4.1)", () => {
  const draft = (w: World) => {
    w.requests = [];
    w.versions[0]!.reviewStatus = "draft";
  };

  it("lets an editor request internal review of their own upload or their task's deliverable", () => {
    expect(authorize(ctxFor(editor(), draft), version(), "request_review_internal")).toEqual(allow);
    const notUploader = ctxFor(editor(), (w) => {
      draft(w);
      w.versions[0]!.uploadedBy = IDS.pm;
    });
    expect(authorize(notUploader, version(), "request_review_internal")).toEqual(allow);
    const neither = ctxFor(editor(), (w) => {
      draft(w);
      w.versions[0]!.uploadedBy = IDS.pm;
      w.tasks[0]!.assigneeId = IDS.otherEditor;
    });
    expect(authorize(neither, version(), "request_review_internal")).toEqual(denied("role"));
    expect(authorize(ctxFor(scriptwriter(), draft), version(), "request_review_internal")).toEqual(
      denied("role"),
    );
  });

  it("follows the version review table and the one-open-request rule", () => {
    expect(authorize(ctxFor(pm()), version(), "request_review_internal")).toEqual(conflict("INVALID_TRANSITION"));
    const processing = ctxFor(pm(), (w) => {
      draft(w);
      w.versions[0]!.processingStatus = "processing";
    });
    expect(authorize(processing, version(), "request_review_internal")).toEqual(conflict("INVALID_TRANSITION"));
    expect(authorize(ctxFor(pm(), draft), version(), "request_review_client")).toEqual(conflict("INVALID_TRANSITION"));
    const noD2 = ctxFor(pm(), (w) => {
      draft(w);
      w.workspace.requireInternalReview = false;
    });
    expect(authorize(noD2, version(), "request_review_client")).toEqual(allow);
    const internalApproved = ctxFor(pm(), (w) => {
      draft(w);
      w.versions[0]!.reviewStatus = "internal_approved";
    });
    expect(authorize(internalApproved, version(), "request_review_client")).toEqual(allow);
    expect(authorize(internalApproved, version(), "request_review_internal")).toEqual(conflict("INVALID_TRANSITION"));
  });

  it("takes cancel from the review request table: requester, PM, owner", () => {
    expect(authorize(ctxFor(editor()), version(), "cancel_request")).toEqual(allow);
    expect(authorize(ctxFor(pm()), request(), "cancel_request")).toEqual(allow);
    expect(authorize(ctxFor(owner()), request(), "cancel_request")).toEqual(allow);
    expect(authorize(ctxFor(scriptwriter()), version(), "cancel_request")).toEqual(denied("role"));
    const cancelled = ctxFor(editor(), (w) => {
      openRequest(w).status = "cancelled";
    });
    expect(authorize(cancelled, request(), "cancel_request")).toEqual(conflict("INVALID_TRANSITION"));
    expect(authorize(cancelled, version(), "cancel_request")).toEqual(denied("not_found", 404));
  });
});

describe("guest decisions (D10)", () => {
  it("allows a verified guest whose email is on the open client-stage request", () => {
    expect(authorize(ctxFor(guest(), clientStage), version(), "approve")).toEqual(allow);
    const upper = guest({ email: IDS.guestEmail.toUpperCase() });
    expect(authorize(ctxFor(upper, clientStage), version(), "approve")).toEqual(allow);
  });

  it("treats the link as a ceiling", () => {
    const noApprove = ctxFor(guest(), (w) => {
      clientStage(w);
      w.shareLinks[0]!.canApprove = false;
    });
    expect(authorize(noApprove, version(), "approve")).toEqual(denied("link_permission"));
    const presentation = ctxFor(guest(), (w) => {
      clientStage(w);
      w.shareLinks[0]!.mode = "presentation";
    });
    expect(authorize(presentation, version(), "request_changes")).toEqual(denied("link_permission"));
  });

  it("needs an assigned email on a client-stage request, then a verified one", () => {
    expect(authorize(ctxFor(guest()), version(), "approve")).toEqual(denied("not_assigned_reviewer"));
    const stranger = guest({ email: "someone@else.example" });
    expect(authorize(ctxFor(stranger, clientStage), version(), "approve")).toEqual(
      denied("not_assigned_reviewer"),
    );
    const unverified = guest({ emailVerified: false });
    expect(authorize(ctxFor(unverified, clientStage), version(), "approve")).toEqual(
      denied("email_unverified"),
    );
  });

  it("sees only its active link's scope", () => {
    expect(authorize(ctxFor(guest()), version("v-2"), "view")).toEqual(denied("visibility", 404));
    const revoked = ctxFor(guest(), (w) => {
      w.shareLinks[0]!.status = "revoked";
    });
    expect(authorize(revoked, version(), "view")).toEqual(denied("not_found", 404));
    expect(authorize(ctxFor(guest()), comment("c-internal"), "view")).toEqual(denied("visibility", 404));
    expect(authorize(ctxFor(guest()), comment("c-client"), "view")).toEqual(allow);
  });

  it("downloads only with the link permission and the version flag (Q8)", () => {
    expect(authorize(ctxFor(guest()), version(), "download")).toEqual(denied("link_permission"));
    const both = ctxFor(guest(), (w) => {
      w.versions[0]!.clientDownloadEnabled = true;
    });
    expect(authorize(both, version(), "download")).toEqual(allow);
  });
});

describe("clients (§5.6, Invariant 13)", () => {
  it("sees granted, client-visible content of its own client only", () => {
    expect(authorize(ctxFor(client()), version(), "view")).toEqual(allow);
    expect(authorize(ctxFor(client()), version("v-2"), "view")).toEqual(denied("not_member", 404));
    const hidden = ctxFor(client(), (w) => {
      w.versions[0]!.isClientVisible = false;
    });
    expect(authorize(hidden, version(), "view")).toEqual(denied("visibility", 404));
    expect(authorize(ctxFor(client()), comment("c-internal"), "view")).toEqual(denied("visibility", 404));
    expect(authorize(ctxFor(client()), task(), "view")).toEqual(denied("visibility", 404));
    expect(authorize(ctxFor(client()), request(), "view")).toEqual(denied("visibility", 404));
  });

  it("decides only when assigned, resolves only its own comments", () => {
    expect(authorize(ctxFor(client()), version(), "approve")).toEqual(denied("not_assigned_reviewer"));
    // Q2: a client seat on an internal-stage request does not let the client decide.
    const internalSeat = ctxFor(client(), (w) => {
      openRequest(w).reviewers.push({ id: "s-client", userId: IDS.client, guestEmail: null, state: "pending" });
    });
    expect(authorize(internalSeat, version(), "approve")).toEqual(denied("not_assigned_reviewer"));
    expect(authorize(ctxFor(client(), clientStage), version(), "approve")).toEqual(allow);
    expect(authorize(ctxFor(client()), comment("c-client"), "resolve")).toEqual(allow);
    expect(authorize(ctxFor(client()), version(), "resolve")).toEqual(denied("role"));
    expect(authorize(ctxFor(client()), version(), "comment_internal")).toEqual(denied("role"));
    expect(authorize(ctxFor(client()), version(), "download")).toEqual(denied("role"));
  });
});

describe("task-scoped access (A5.1 Q5)", () => {
  // Tom is assigned task t-2 only, with no project assignment.
  it("sees the project, his task and its deliverables, and nothing else in the project", () => {
    const tom = ctxFor(otherEditor());
    expect(authorize(tom, project(), "view")).toEqual(allow);
    expect(authorize(tom, task("t-2"), "view")).toEqual(allow);
    expect(authorize(tom, deliverable("d-3"), "view")).toEqual(allow);
    expect(authorize(tom, version("v-3"), "view")).toEqual(allow);
    expect(authorize(tom, task("t-1"), "view")).toEqual(denied("not_member", 404));
    expect(authorize(tom, deliverable("d-1"), "view")).toEqual(denied("not_member", 404));
    expect(authorize(tom, version("v-1"), "view")).toEqual(denied("not_member", 404));
    expect(authorize(tom, comment("c-client"), "view")).toEqual(denied("not_member", 404));
    expect(authorize(tom, request(), "view")).toEqual(denied("not_member", 404));
    expect(authorize(tom, project("p-2"), "view")).toEqual(denied("not_member", 404));
  });

  it("acts only under his task; a new deliverable needs project membership", () => {
    const tom = ctxFor(otherEditor());
    expect(authorize(tom, deliverable("d-3"), "upload")).toEqual(allow);
    expect(authorize(tom, version("v-3"), "request_review_internal")).toEqual(allow);
    expect(authorize(tom, deliverable("d-1"), "upload")).toEqual(denied("not_member", 404));
    expect(authorize(tom, version("v-1"), "request_review_internal")).toEqual(denied("not_member", 404));
    expect(authorize(tom, project(), "upload")).toEqual(denied("role"));
    const assigned = ctxFor(otherEditor(), (w) => {
      w.memberProjectIds = ["p-1"];
    });
    expect(authorize(assigned, project(), "upload")).toEqual(allow);
    expect(authorize(assigned, deliverable("d-1"), "view")).toEqual(allow);
  });
});

describe("project scope (Q1)", () => {
  it("limits editors and scriptwriters to their projects, managers see all", () => {
    expect(authorize(ctxFor(otherEditor()), version(), "view")).toEqual(denied("not_member", 404));
    expect(authorize(ctxFor(editor()), version("v-2"), "view")).toEqual(denied("not_member", 404));
    expect(authorize(ctxFor(scriptwriter()), version(), "view")).toEqual(allow);
    expect(authorize(ctxFor(pm()), version("v-2"), "view")).toEqual(allow);
  });
});

describe("read-only workspace (§5.7)", () => {
  const locked = (w: World) => {
    w.workspace.status = "read_only";
  };

  it("keeps the allowlist working", () => {
    expect(authorize(ctxFor(pm(), locked), version(), "view")).toEqual(allow);
    expect(authorize(ctxFor(pm(), locked), version(), "download")).toEqual(allow);
    expect(authorize(ctxFor(pm(), locked), shareLink(), "share_link_revoke")).toEqual(allow);
  });

  it("blocks every other action, and outranks state but not role", () => {
    expect(authorize(ctxFor(pm(), locked), version(), "comment")).toEqual(denied("read_only"));
    expect(authorize(ctxFor(pm(), locked), version(), "approve")).toEqual(denied("read_only"));
    expect(authorize(ctxFor(pm(), locked), version(), "request_review_internal")).toEqual(
      denied("read_only"),
    );
    expect(authorize(ctxFor(owner(), locked), payout(), "payout_settle")).toEqual(denied("read_only"));
    expect(authorize(ctxFor(editor(), locked), deliverable(), "share_link_create")).toEqual(
      denied("role"),
    );
  });

  it("denies everything when suspended", () => {
    const suspended = (w: World) => {
      w.workspace.status = "suspended";
    };
    expect(authorize(ctxFor(pm(), suspended), version(), "view")).toEqual(denied("read_only"));
  });

  it("agrees with the domain tables' read-only rows", () => {
    // The machines behind authz actions; notifications and billing are not resource actions here.
    const mapped = [MACHINES.reviewRequest, MACHINES.task, MACHINES.shareLink, MACHINES.payoutRequest];
    const allowedWhenReadOnly = mapped.flatMap((machine) =>
      machine.transitions.filter((row) => row.allowedWhenReadOnly).map((row) => `${machine.name}:${row.command}`),
    );
    expect(allowedWhenReadOnly).toEqual(["share_link:revoke"]);
    expect(READ_ONLY_ALLOWED.has("share_link_revoke")).toBe(true);
  });
});

describe("platform admins (D17) and system callers", () => {
  const every = function* () {
    for (const kind of RESOURCE_KINDS) {
      const id = { project: "p-1", task: "t-1", deliverable: "d-1", version: "v-1", comment: "c-client", review_request: "r-1", share_link: "l-1", payout_request: "po-1", member: "m-ed", project_container: "pc-1", raw_folder: "rf-1", project_file: "pf-1", deleted_item: "deliverable:d-gone", script: "s-1", script_version: "sv-1", storyboard: "b-1", storyboard_version: "bv-1", canvas: "p-1", canvas_publication: "cp-1", channel: "ch-1", message: "msg-1", own_view: WS, workspace: WS }[kind];
      for (const action of RESOURCE_ACTIONS[kind] as readonly Action[]) yield { ref: { kind, id }, action };
    }
  };

  it("denies a platform admin every tenant resource with 404, support grant or not", () => {
    for (const actor of [platformAdmin(), { ...platformAdmin(), supportGrantId: "sg-1" }]) {
      for (const { ref, action } of every()) {
        expect(authorize(ctxFor(actor), ref, action)).toEqual(denied("not_member", 404));
      }
    }
  });

  it("refuses system callers, which skip authorize (§5.1)", () => {
    for (const { ref, action } of every()) {
      expect(authorize(ctxFor(system()), ref, action)).toEqual(denied("role"));
    }
  });

  it("answers 404 for another workspace's actor and for unknown ids", () => {
    const foreign = { ...pm(), workspaceId: "ws-2" };
    expect(authorize(ctxFor(foreign), version(), "view")).toEqual(denied("not_found", 404));
    expect(authorize(ctxFor(pm()), version("v-missing"), "view")).toEqual(denied("not_found", 404));
  });

  it("rejects an action that does not belong to the resource kind", () => {
    expect(() => authorize(ctxFor(pm()), project(), "approve")).toThrow(/not an action on a project/);
  });
});

describe("scripts (SCRIPTS-V2 §3)", () => {
  const scriptLink = (w: World) =>
    Object.assign(w.shareLinks[0]!, { scopeType: "script", scriptId: "s-1", deliverableId: null, projectId: null });

  it("never lets the publisher decide, even with a seat; the other seated manager may", () => {
    const priyaPublished = (w: World) => {
      w.scriptVersions[0]!.publishedById = IDS.pm;
    };
    expect(authorize(ctxFor(pm(), priyaPublished), scriptVersion(), "approve")).toEqual(denied("separation_of_duties"));
    expect(authorize(ctxFor(owner(), priyaPublished), scriptVersion(), "approve")).toEqual(allow);
  });

  it("an account that is gone published it: nobody is taken for the publisher", () => {
    const ctx = ctxFor(pm(), (w) => {
      w.scriptVersions[0]!.publishedById = null;
    });
    expect(authorize(ctx, scriptVersion(), "approve")).toEqual(allow);
  });

  it("an editor asks for no review of a script, not even of a version of their own (403)", () => {
    const ctx = ctxFor(editor(), (w) => {
      w.requests = [];
      Object.assign(w.scriptVersions[0]!, { reviewStatus: "draft", publishedById: IDS.editor });
    });
    expect(authorize(ctx, scriptVersion(), "request_review_internal")).toEqual(denied("role"));
  });

  it("a restricted script is unknown to a scriptwriter it is not shared with (404), and open to an editor it is", () => {
    expect(authorize(ctxFor(scriptwriter()), script("s-2"), "view")).toEqual(denied("not_found", 404));
    expect(authorize(ctxFor(otherEditor()), script("s-2"), "view")).toEqual(allow);
    expect(authorize(ctxFor(otherEditor()), script("s-2"), "update")).toEqual(denied("role"));
  });

  it("a client gets 404 for the draft, a snapshot and a hidden version, and the same answer as for an unknown id", () => {
    const unknown = authorize(ctxFor(client()), scriptVersion("nope"), "view");
    expect(unknown).toEqual(denied("not_found", 404));
    expect(authorize(ctxFor(client()), scriptVersion(), "view")).toEqual(allow);
    expect(authorize(ctxFor(client()), script(), "view")).toEqual(unknown);
    expect(authorize(ctxFor(client()), scriptVersion("sv-0"), "view")).toEqual(unknown);
    const hidden = ctxFor(client(), (w) => {
      w.scriptVersions[0]!.isClientVisible = false;
    });
    expect(authorize(hidden, scriptVersion(), "view")).toEqual(unknown);
    const othersClient = ctxFor(client(), (w) => {
      w.projects[0]!.clientId = "c-2";
    });
    expect(authorize(othersClient, scriptVersion(), "view")).toEqual(unknown);
  });

  it("a video link opens no script, a script link no video and no other script", () => {
    expect(authorize(ctxFor(guest()), scriptVersion(), "view")).toEqual(denied("not_found", 404));
    expect(authorize(ctxFor(guest(), scriptLink), scriptVersion(), "view")).toEqual(allow);
    expect(authorize(ctxFor(guest(), scriptLink), version(), "view")).toEqual(denied("visibility", 404));
    const another = ctxFor(guest(), (w) => {
      scriptLink(w);
      w.shareLinks[0]!.scriptId = "s-2";
    });
    expect(authorize(another, scriptVersion(), "view")).toEqual(denied("not_found", 404));
  });

  it("keeps a script that was reviewed, whoever asks, and says why", () => {
    for (const actor of [owner(), scriptwriter()]) {
      const refused = authorize(ctxFor(actor), script(), "delete");
      expect(refused).toEqual(conflict("SCRIPT_HAS_REVIEW_HISTORY"));
      if (refused.allow) throw new Error("expected a denial");
      expect(httpDenial(refused)).toMatchObject({ status: 409, code: "SCRIPT_HAS_REVIEW_HISTORY" });
    }
    expect(authorize(ctxFor(owner()), script("s-2"), "delete")).toEqual(allow);
  });
});

describe("tasks and deliverables", () => {
  it("delivers, reopens and archives by the task table", () => {
    const approved = (w: World) => {
      w.tasks[0]!.category = "approved";
    };
    expect(authorize(ctxFor(pm(), approved), task(), "deliver")).toEqual(allow);
    expect(authorize(ctxFor(pm()), task(), "deliver")).toEqual(conflict("INVALID_TRANSITION"));
    expect(authorize(ctxFor(editor(), approved), task(), "deliver")).toEqual(denied("role"));
    expect(authorize(ctxFor(owner()), task(), "archive")).toEqual(allow);
  });

  it("refuses uploads to a delivered deliverable and lets authors delete their own", () => {
    const delivered = (w: World) => {
      w.deliverables[0]!.delivered = true;
    };
    expect(authorize(ctxFor(editor(), delivered), deliverable(), "upload")).toEqual(conflict("DELIVERABLE_DELIVERED"));
    expect(authorize(ctxFor(pm(), delivered), deliverable(), "reopen")).toEqual(allow);
    const fresh = (w: World) => {
      w.deliverables[0]!.hasHistory = false;
    };
    expect(authorize(ctxFor(editor(), fresh), deliverable(), "delete_deliverable")).toEqual(allow);
    expect(authorize(ctxFor(editor()), deliverable(), "delete_deliverable")).toEqual(denied("state"));
    expect(authorize(ctxFor(pm()), deliverable(), "delete_deliverable")).toEqual(denied("state"));
    expect(authorize(ctxFor(scriptwriter(), fresh), deliverable(), "delete_deliverable")).toEqual(denied("role"));
    expect(authorize(ctxFor(client()), deliverable(), "upload")).toEqual(denied("role"));
  });
});

describe("domain codes on state denials (A5.1 Q3)", () => {
  it("answers 409 with the code over HTTP, and greys the action out in _perm", () => {
    const delivered = authorize(
      ctxFor(editor(), (w) => {
        w.deliverables[0]!.delivered = true;
      }),
      deliverable(),
      "upload",
    );
    if (delivered.allow) throw new Error("expected a denial");
    expect(httpDenial(delivered)).toEqual({ status: 409, code: "DELIVERABLE_DELIVERED", reason: "state" });
  });

  it("keeps 403 for state denials without a domain code, and 404/403 otherwise", () => {
    const tombstone = authorize(
      ctxFor(pm(), (w) => {
        w.comments[0]!.deleted = true;
      }),
      comment("c-internal"),
      "resolve",
    );
    if (tombstone.allow) throw new Error("expected a denial");
    expect(httpDenial(tombstone)).toEqual({ status: 403, code: "FORBIDDEN", reason: "state" });
    const hidden = authorize(ctxFor(otherEditor()), version(), "view");
    if (hidden.allow) throw new Error("expected a denial");
    expect(httpDenial(hidden)).toEqual({ status: 404, code: "NOT_FOUND", reason: "not_member" });
  });

  it("drops the code when the read-only lock outranks the state", () => {
    const locked = authorize(
      ctxFor(editor(), (w) => {
        w.deliverables[0]!.delivered = true;
        w.workspace.status = "read_only";
      }),
      deliverable(),
      "upload",
    );
    expect(locked).toEqual(denied("read_only"));
  });
});

describe("epochs (§5.8)", () => {
  it("marks a context stale when the stored epoch moved on", () => {
    expect(isPolicyContextStale(ctxFor(member("editor", IDS.editor, 3), (w) => {
      w.workspace.currentEpoch = 4;
    }))).toBe(true);
    expect(isPolicyContextStale(ctxFor(editor()))).toBe(false);
    expect(isPolicyContextStale(ctxFor(guest()))).toBe(false);
  });
});

describe("a client channel whose project is another company's now", () => {
  const channel = { kind: "channel", id: "ch-1" } as const;
  const message = { kind: "message", id: "msg-1" } as const;
  /** `ch-1` as a client channel made for `clientId`, with the PM's message in it; `p-1` is `c-1`'s. */
  const madeFor = (clientId: string) =>
    ctxFor(pm(), (w) => {
      Object.assign(w.channels[0]!, { kind: "client", clientId });
      w.messages[0]!.authorUserId = IDS.pm;
    });

  it("is written to by nobody, not even whoever wrote the message", () => {
    expect(authorize(madeFor("c-1"), channel, "post")).toEqual(allow);
    expect(authorize(madeFor("c-1"), message, "edit_message")).toEqual(allow);
    for (const [ref, action] of [[channel, "post"], [message, "react"], [message, "edit_message"]] as const) {
      expect(authorize(madeFor("c-2"), ref, action), action).toEqual(conflict("CHANNEL_COMPANY_CHANGED"));
    }
    // It is still read.
    expect(authorize(madeFor("c-2"), channel, "view")).toEqual(allow);
  });
});
