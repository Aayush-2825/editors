/**
 * Generated permission matrix (ROADMAP A5): every profile × action × state in
 * `matrix/spec.ts` is built as a PolicyContext and decided by `authorize`.
 * A mismatch prints the profile, action, state and both answers.
 */
import { describe, expect, it } from "vitest";
import { allowedActions } from "../src/allowed-actions.js";
import { authorize } from "../src/authorize.js";
import type { Actor } from "../src/actor.js";
import { httpDenial, type ResourceRef, type Action } from "../src/actions.js";
import {
  IDS,
  client,
  ctxFor,
  editor,
  guest,
  owner,
  pm,
  scriptwriter,
  type World,
  WS,
} from "../src/testing/fixtures.js";
import {
  COMMENT_RULES,
  CONTAINER_CASES,
  CONTAINER_RULES,
  DELETED_CASES,
  expectedRestore,
  DELIVERABLE_RULES,
  PROFILES,
  TASK_CATEGORIES,
  MEMBER_TARGET_ROLES,
  PROJECT_RULES,
  RAW_CASES,
  RAW_RULES,
  SCRIPT_CASES,
  SCRIPT_RULES,
  SCRIPT_VERSION_RULES,
  SCRIPT_VERSION_SITUATIONS,
  STORYBOARD_ACCESS,
  CANVAS_PUBLICATION_ACTIONS,
  CANVAS_RULES,
  expectedCanvas,
  expectedCanvasPublication,
  STORYBOARD_RULES,
  expectedStoryboard,
  expectedStoryboardVersion,
  type StoryboardAccess,
  type StoryboardVersionState,
  TASK_RULES,
  VERSION_RULES,
  WORKSPACE_RULES,
  expectedContainer,
  expectedMember,
  expectedProject,
  expectedRaw,
  expectedTaskAssign,
  expectedTaskDelete,
  expectedVersionDelete,
  expectedWorkspace,
  VERSION_SITUATIONS,
  expectedComment,
  expectedDeliverable,
  expectedPayout,
  expectedShareLink,
  expectedTask,
  expectedVersion,
  expectedRequest,
  expectedScript,
  expectedScriptComment,
  expectedScriptVersion,
  expectedTaskComment,
  expectedTaskScoped,
  TASK_COMMENT_RULES,
  TASK_SCOPE_CASES,
  type CommentState,
  type DeliverableState,
  type Expected,
  type PayoutState,
  type Profile,
  type ScriptCase,
  type ScriptCommentState,
  type ScriptState,
  type ScriptVersionAction,
  type ScriptVersionState,
  type SeatState,
  type VersionAction,
  type VersionState,
} from "./matrix/spec.js";

const BOOLS = [false, true] as const;
const WORKSPACES = ["active", "past_due", "read_only", "suspended"] as const;
const SEATS: readonly SeatState[] = ["none", "pending", "ineligible", "approved"];
const SOMEONE = "u-someone-else";
const DEFAULT_LINK: VersionState["link"] = { mode: "review", canComment: true, canApprove: true, canDownload: true };
const LINKS: VersionState["link"][] = (["review", "presentation"] as const).flatMap((mode) =>
  BOOLS.flatMap((canComment) =>
    BOOLS.flatMap((canApprove) => BOOLS.map((canDownload) => ({ mode, canComment, canApprove, canDownload }))),
  ),
);

/** The container `pc-1` as one of the cases of the spec describes it. */
const containerWorld =
  (below: (typeof CONTAINER_CASES)[number], workspace: VersionState["workspace"]) =>
  (actor: Actor) =>
  (w: World): void => {
    w.workspace.status = workspace;
    Object.assign(w.containers[0]!, { clientId: below.ownClient ? "c-1" : "c-2", leadsToWork: below.leadsToWork });
    if ("tasked" in below && actor.kind === "member" && w.memberProjectIds !== null) {
      w.memberProjectIds = [];
      w.tasks[0]!.assigneeId = actor.userId;
    }
  };

/** The folder `rf-1` and the file `pf-1` as one of the cases of the spec describes them. */
const rawWorld =
  (item: (typeof RAW_CASES)[number], workspace: VersionState["workspace"]) =>
  (actor: Actor) =>
  (w: World): void => {
    w.workspace.status = workspace;
    const owner = item.own && actor.kind === "member" ? actor.userId : SOMEONE;
    Object.assign(w.rawFolders[0]!, { createdById: owner, assigned: item.itemAssigned });
    Object.assign(w.projectFiles[0]!, { uploadedBy: owner, assigned: item.itemAssigned });
    if (actor.kind !== "member" || w.memberProjectIds === null) return;
    w.memberProjectIds = item.project === "assigned" ? ["p-1"] : [];
    w.tasks.forEach((task, n) => (task.assigneeId = item.project === "task" && n === 0 ? actor.userId : SOMEONE));
  };
/** The deleted item `x` as one of the cases of the spec describes it. */
const deletedWorld =
  (item: (typeof DELETED_CASES)[number], workspace: VersionState["workspace"]) =>
  (actor: Actor) =>
  (w: World): void => {
    w.workspace.status = workspace;
    const by = item.own && actor.kind === "member" ? actor.userId : SOMEONE;
    const projectId = item.kind === "project_container" ? null : "p-1";
    w.deleted = [{ id: "x", kind: item.kind, projectId, taskId: item.onTask ? "t-1" : null, deletedById: by }];
    if (actor.kind !== "member" || w.memberProjectIds === null) return;
    w.memberProjectIds = item.project === "assigned" ? ["p-1"] : [];
    w.tasks.forEach((task, n) => (task.assigneeId = item.project === "task" && n === 0 ? actor.userId : SOMEONE));
  };
const DELETED = { kind: "deleted_item", id: "x" } as const;
/** A comment `c-x` on the task `t-1`, reached as the case says. */
const taskCommentWorld =
  (s: { deleted?: boolean; access?: "project" | "task" | "none"; workspace?: VersionState["workspace"] }) =>
  (actor: Actor) =>
  (w: World): void => {
    base(w, s.workspace ?? "active");
    w.comments = [
      { id: "c-x", versionId: null, taskId: "t-1", audience: "internal", authorUserId: SOMEONE, guestIdentityId: null, deleted: s.deleted ?? false },
    ];
    if (actor.kind !== "member" || w.memberProjectIds === null) return;
    w.memberProjectIds = (s.access ?? "project") === "project" ? ["p-1"] : [];
    w.tasks[0]!.assigneeId = s.access === "task" ? actor.userId : SOMEONE;
  };
const SCRIPT = { kind: "script", id: "s-1" } as const;
const SCRIPT_VERSION = { kind: "script_version", id: "sv-1" } as const;
/** The guest's link shares the script and not the video. */
const scriptLink = (w: World) =>
  Object.assign(w.shareLinks[0]!, { scopeType: "script", scriptId: "s-1", deliverableId: null, projectId: null });
/** The script `s-1` as one of the cases of the spec describes it. */
const scriptWorld =
  (c: Pick<ScriptCase, "visibility" | "project" | "own" | "member">, s: Partial<ScriptState> = {}) =>
  (actor: Actor) =>
  (w: World): void => {
    base(w, s.workspace ?? "active");
    scriptLink(w);
    Object.assign(w.scripts[0]!, {
      projectId: c.project === null ? null : "p-1",
      visibility: c.visibility,
      createdById: c.own && actor.kind === "member" ? actor.userId : SOMEONE,
      isMember: c.member,
      isArchived: s.archived ?? false,
      hasHistory: s.history ?? false,
    });
    if (actor.kind !== "member" || w.memberProjectIds === null) return;
    w.memberProjectIds = c.project === "assigned" ? ["p-1"] : [];
    w.tasks.forEach((task, n) => (task.assigneeId = c.project === "task" && n === 0 ? actor.userId : SOMEONE));
  };
const scriptVersionWorld =
  (s: ScriptVersionState) =>
  (actor: Actor) =>
  (w: World): void => {
    base(w, s.workspace, s.link);
    scriptLink(w);
    const uid = userIdOf(actor);
    Object.assign(w.scripts[0]!, { visibility: "workspace", projectId: s.project === null ? null : "p-1", isArchived: s.archived });
    if (actor.kind === "client") w.memberProjectIds = s.project === "granted" ? ["p-1"] : ["p-2"];
    Object.assign(w.scriptVersions[0]!, {
      published: s.published,
      reviewStatus: s.review,
      isClientVisible: s.clientVisible,
      clientDownloadEnabled: s.clientDownload,
      publishedById: s.publisher && uid ? uid : SOMEONE,
    });
    const r = w.requests.find((request) => request.scriptVersionId === "sv-1")!;
    if (s.request === null) {
      w.requests = [];
      return;
    }
    r.stage = s.request;
    r.requestedBy = s.requester && uid ? uid : SOMEONE;
    r.reviewers =
      s.seat === "none"
        ? [{ id: "s-other", userId: SOMEONE, guestEmail: null, state: "pending" }]
        : [{ id: "s-actor", userId: uid, guestEmail: uid ? null : IDS.guestEmail, state: s.seat }];
  };
const SCRIPT_VERSION_ACTIONS: ScriptVersionAction[] = [
  ...(Object.keys(SCRIPT_VERSION_RULES) as (keyof typeof SCRIPT_VERSION_RULES)[]),
  "approve",
  "request_changes",
];
const BOARD = { kind: "storyboard", id: "b-1" } as const;
const BOARD_VERSION = { kind: "storyboard_version", id: "bv-1" } as const;
const boardLink = (w: World) =>
  Object.assign(w.shareLinks[0]!, { scopeType: "storyboard", storyboardId: "b-1", deliverableId: null, projectId: null });
const boardAccess = (actor: Actor, access: StoryboardAccess) => (w: World) => {
  if (actor.kind !== "member" || w.memberProjectIds === null) return;
  w.memberProjectIds = access === "assigned" ? ["p-1"] : [];
  w.tasks.forEach((task, n) => (task.assigneeId = access === "task" && n === 0 ? actor.userId : SOMEONE));
};
const boardWorld =
  (access: StoryboardAccess, s: Partial<ScriptState> = {}) =>
  (actor: Actor) =>
  (w: World): void => {
    base(w, s.workspace ?? "active");
    boardLink(w);
    Object.assign(w.storyboards[0]!, { isArchived: s.archived ?? false, hasHistory: s.history ?? false });
    boardAccess(actor, access)(w);
  };
const boardVersionWorld =
  (s: StoryboardVersionState) =>
  (actor: Actor) =>
  (w: World): void => {
    base(w, s.workspace, s.link);
    boardLink(w);
    const uid = userIdOf(actor);
    w.storyboards[0]!.isArchived = s.archived;
    boardAccess(actor, s.access)(w);
    if (actor.kind === "client") w.memberProjectIds = s.project === "granted" ? ["p-1"] : ["p-2"];
    Object.assign(w.storyboardVersions[0]!, {
      reviewStatus: s.review,
      isClientVisible: s.clientVisible,
      clientDownloadEnabled: s.clientDownload,
      publishedById: s.publisher && uid ? uid : SOMEONE,
    });
    const r = w.requests.find((request) => request.storyboardVersionId === "bv-1")!;
    if (s.request === null) {
      w.requests = [];
      return;
    }
    r.stage = s.request;
    r.requestedBy = s.requester && uid ? uid : SOMEONE;
    r.reviewers =
      s.seat === "none"
        ? [{ id: "s-other", userId: SOMEONE, guestEmail: null, state: "pending" }]
        : [{ id: "s-actor", userId: uid, guestEmail: uid ? null : IDS.guestEmail, state: s.seat }];
  };
const CANVAS = { kind: "canvas", id: "p-1" } as const;
const PUBLICATION = { kind: "canvas_publication", id: "cp-1" } as const;
const canvasWorld =
  (access: StoryboardAccess, workspace: VersionState["workspace"] = "active", link: VersionState["link"] = DEFAULT_LINK, current = true, project: "granted" | "other" = "granted") =>
  (actor: Actor) =>
  (w: World): void => {
    base(w, workspace, link);
    Object.assign(w.shareLinks[0]!, { scopeType: "canvas", canvasProjectId: "p-1", canvasItems: new Set(["d-1", "v-1"]), deliverableId: null, projectId: null });
    boardAccess(actor, access)(w);
    if (actor.kind === "client") w.memberProjectIds = project === "granted" ? ["p-1"] : ["p-2"];
    w.canvasPublications[0]!.isCurrent = current;
  };

/** A comment `c-x` on the version, or on the live draft. */
const scriptCommentWorld =
  (s: Partial<ScriptCommentState>) =>
  (actor: Actor) =>
  (w: World): void => {
    base(w, s.workspace ?? "active", s.link);
    scriptLink(w);
    w.comments = [
      {
        id: "c-x",
        versionId: null,
        scriptId: "s-1",
        scriptVersionId: s.on === "draft" ? null : "sv-1",
        audience: s.audience ?? "client",
        authorUserId: s.own ? (userIdOf(actor) ?? SOMEONE) : SOMEONE,
        guestIdentityId: null,
        deleted: s.deleted ?? false,
      },
    ];
  };
const rawActions = (Object.keys(RAW_RULES) as (keyof typeof RAW_RULES)[]).flatMap((kind) =>
  (Object.keys(RAW_RULES[kind]) as Action[]).map((action) => ({
    action,
    ref: { kind, id: kind === "raw_folder" ? "rf-1" : "pf-1" } as const,
  })),
);

const isMember = (p: Profile) => p === "owner" || p === "pm" || p === "editor" || p === "scriptwriter";

function actorFor(profile: Profile, verified = true): Actor {
  switch (profile) {
    case "owner":
      return owner();
    case "pm":
      return pm();
    case "editor":
      return editor();
    case "scriptwriter":
      return scriptwriter();
    case "client":
      return client();
    case "guest":
      return guest({ emailVerified: verified });
  }
}

const userIdOf = (actor: Actor): string | null =>
  actor.kind === "member" || actor.kind === "client" ? actor.userId : null;

/** Base edits every matrix applies: workspace status and the link. */
function base(w: World, workspace: VersionState["workspace"], link: VersionState["link"] = DEFAULT_LINK) {
  w.workspace.status = workspace;
  Object.assign(w.shareLinks[0]!, link);
}

type Mismatch = string;
function check(
  mismatches: Mismatch[],
  actor: Actor,
  edit: (w: World) => void,
  ref: ResourceRef,
  action: Action,
  expected: Expected,
  describeState: () => string,
): void {
  const decision = authorize(ctxFor(actor, edit), ref, action);
  const actual: Expected = decision.allow ? true : decision.reason;
  if (actual !== expected) {
    mismatches.push(`${actor.kind}/${"role" in actor ? actor.role : ""} ${action} ${describeState()}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function report(mismatches: Mismatch[], checked: number, minimum: number): void {
  expect(checked).toBeGreaterThanOrEqual(minimum);
  expect(mismatches.slice(0, 25), `${mismatches.length} of ${checked} cases disagree`).toEqual([]);
}

/* ------------------------------------------------------------------ */

function* versionStates(profile: Profile): Generator<VersionState> {
  const member = isMember(profile);
  const manager = profile === "owner" || profile === "pm";
  for (const sit of VERSION_SITUATIONS)
    for (const clientVisible of BOOLS)
      for (const clientDownload of BOOLS)
        for (const seat of sit.request ? SEATS : (["none"] as const))
          for (const uploader of member ? BOOLS : [false])
            for (const requester of member && sit.request ? BOOLS : [false])
              for (const assignee of member ? BOOLS : [false])
                for (const workspace of WORKSPACES)
                  for (const requireInternalReview of manager ? BOOLS : [true])
                    for (const link of profile === "guest" ? LINKS : [DEFAULT_LINK])
                      for (const verified of profile === "guest" ? BOOLS : [true])
                        yield {
                          ...sit,
                          clientVisible,
                          clientDownload,
                          seat,
                          uploader,
                          requester,
                          assignee,
                          workspace,
                          requireInternalReview,
                          link,
                          verified,
                        };
}

function versionWorld(actor: Actor, s: VersionState) {
  const uid = userIdOf(actor);
  return (w: World) => {
    base(w, s.workspace, s.link);
    w.workspace.requireInternalReview = s.requireInternalReview;
    const v = w.versions[0]!;
    v.processingStatus = s.processing;
    v.reviewStatus = s.review;
    v.isClientVisible = s.clientVisible;
    v.clientDownloadEnabled = s.clientDownload;
    v.uploadedBy = s.uploader && uid ? uid : SOMEONE;
    w.deliverables[0]!.hasClientVisibleVersion = s.clientVisible;
    w.tasks[0]!.assigneeId = s.assignee && uid ? uid : SOMEONE;
    if (s.request === null) {
      w.requests = [];
      return;
    }
    const r = w.requests[0]!;
    r.stage = s.request;
    r.requestedBy = s.requester && uid ? uid : SOMEONE;
    r.reviewers =
      s.seat === "none"
        ? [{ id: "s-other", userId: SOMEONE, guestEmail: null, state: "pending" }]
        : [
            {
              id: "s-actor",
              userId: uid,
              guestEmail: uid ? null : IDS.guestEmail,
              state: s.seat,
            },
          ];
  };
}

const VERSION_ACTIONS: VersionAction[] = [
  ...(Object.keys(VERSION_RULES) as (keyof typeof VERSION_RULES)[]),
  "approve",
  "request_changes",
];

describe("generated permission matrix", () => {
  for (const profile of PROFILES) {
    it(`versions: ${profile}`, () => {
      const mismatches: Mismatch[] = [];
      let checked = 0;
      for (const s of versionStates(profile)) {
        const actor = actorFor(profile, s.verified);
        const edit = versionWorld(actor, s);
        for (const action of VERSION_ACTIONS) {
          checked++;
          check(mismatches, actor, edit, { kind: "version", id: "v-1" }, action, expectedVersion(profile, action, s), () =>
            JSON.stringify(s),
          );
        }
      }
      report(mismatches, checked, 1000);
    });
  }

  it("comments: every profile", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const audience of ["internal", "client"] as const)
        for (const deleted of BOOLS)
          for (const own of profile === "guest" ? [false] : BOOLS)
            for (const workspace of WORKSPACES)
              for (const link of profile === "guest" ? LINKS : [DEFAULT_LINK]) {
                const s: CommentState = { audience, deleted, own, workspace, link };
                const actor = actorFor(profile);
                const uid = userIdOf(actor);
                const edit = (w: World) => {
                  base(w, workspace, link);
                  w.comments = [
                    {
                      id: "c-x",
                      versionId: "v-1",
                      audience,
                      authorUserId: own && uid ? uid : SOMEONE,
                      guestIdentityId: null,
                      deleted,
                    },
                  ];
                };
                for (const action of Object.keys(COMMENT_RULES) as (keyof typeof COMMENT_RULES)[]) {
                  checked++;
                  check(mismatches, actor, edit, { kind: "comment", id: "c-x" }, action, expectedComment(profile, action, s), () =>
                    JSON.stringify(s),
                  );
                }
              }
    report(mismatches, checked, 500);
  });

  it("comments on a task: every profile", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const deleted of BOOLS)
        for (const access of ["project", "task", "none"] as const)
          for (const workspace of WORKSPACES) {
            const actor = actorFor(profile);
            for (const action of Object.keys(TASK_COMMENT_RULES) as (keyof typeof TASK_COMMENT_RULES)[]) {
              const ref = action === "comment_internal" ? ({ kind: "task", id: "t-1" } as const) : ({ kind: "comment", id: "c-x" } as const);
              const s = { deleted, access, workspace };
              checked++;
              check(mismatches, actor, taskCommentWorld(s)(actor), ref, action, expectedTaskComment(profile, action, s), () =>
                JSON.stringify(s),
              );
            }
          }
    report(mismatches, checked, 500);
  });

  it("deliverables: every profile", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const status of ["draft", "in_review", "approved"] as const)
        for (const delivered of BOOLS)
          for (const archived of BOOLS)
            for (const own of isMember(profile) ? BOOLS : [false])
              for (const history of BOOLS)
              for (const clientVisible of BOOLS)
                for (const workspace of WORKSPACES) {
                  const s: DeliverableState = { status, delivered, archived, own, history, clientVisible, workspace };
                  const actor = actorFor(profile);
                  const uid = userIdOf(actor);
                  const edit = (w: World) => {
                    base(w, workspace);
                    Object.assign(w.deliverables[0]!, {
                      status,
                      delivered,
                      isArchived: archived,
                      createdById: own && uid ? uid : SOMEONE,
                      hasHistory: history,
                      hasClientVisibleVersion: clientVisible,
                    });
                  };
                  for (const action of Object.keys(DELIVERABLE_RULES) as (keyof typeof DELIVERABLE_RULES)[]) {
                    checked++;
                    check(mismatches, actor, edit, { kind: "deliverable", id: "d-1" }, action, expectedDeliverable(profile, action, s), () =>
                      JSON.stringify(s),
                    );
                  }
                }
    report(mismatches, checked, 1000);
  });

  it("tasks: every profile", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const category of TASK_CATEGORIES)
        for (const workspace of WORKSPACES) {
          const actor = actorFor(profile);
          const edit = (w: World) => {
            base(w, workspace);
            w.tasks[0]!.category = category;
          };
          checked++;
          check(mismatches, actor, edit, { kind: "task", id: "t-1" }, "delete", expectedTaskDelete(profile, category, workspace), () =>
            `${category} ${workspace}`,
          );
          checked++;
          check(mismatches, actor, edit, { kind: "task", id: "t-1" }, "assign", expectedTaskAssign(profile, workspace), () =>
            `${category} ${workspace}`,
          );
          for (const action of Object.keys(TASK_RULES) as (keyof typeof TASK_RULES)[]) {
            checked++;
            check(mismatches, actor, edit, { kind: "task", id: "t-1" }, action, expectedTask(profile, action, category, workspace), () =>
              `${category} ${workspace}`,
            );
          }
        }
    report(mismatches, checked, 500);
  });

  it("share links: every profile", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const status of ["active", "revoked", "expired"] as const)
        for (const workspace of WORKSPACES) {
          const actor = actorFor(profile);
          const edit = (w: World) => {
            base(w, workspace);
            w.shareLinks[0]!.status = status;
          };
          for (const action of ["view", "share_link_revoke"] as const) {
            checked++;
            check(mismatches, actor, edit, { kind: "share_link", id: "l-1" }, action, expectedShareLink(profile, action, status, workspace), () =>
              `${status} ${workspace}`,
            );
          }
        }
    report(mismatches, checked, 100);
  });

  it("review requests: every profile (§4.2, Q2)", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    const STATUSES = ["open", "approved", "changes_requested", "cancelled", "superseded", "expired"] as const;
    for (const profile of PROFILES)
      for (const stage of ["internal", "client"] as const)
        for (const status of STATUSES)
          for (const requester of isMember(profile) && profile !== "scriptwriter" ? BOOLS : [false])
            for (const workspace of WORKSPACES) {
              const actor = actorFor(profile);
              const uid = userIdOf(actor);
              const edit = (w: World) => {
                base(w, workspace);
                Object.assign(w.requests[0]!, { stage, status, requestedBy: requester && uid ? uid : SOMEONE });
              };
              for (const action of ["view", "cancel_request", "amend_reviewers"] as const) {
                checked++;
                check(mismatches, actor, edit, { kind: "review_request", id: "r-1" }, action, expectedRequest(profile, action, { stage, status, requester, workspace }), () =>
                  `${stage} ${status} requester=${requester} ${workspace}`,
                );
              }
            }
    report(mismatches, checked, 500);
  });

  it("task-scoped access: assignee of task A acting on task B (Q5)", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of ["editor", "scriptwriter"] as const)
      for (const ownTask of BOOLS)
        for (const projectMember of BOOLS) {
          const actor = actorFor(profile);
          const uid = userIdOf(actor)!;
          const edit = (w: World) => {
            w.memberProjectIds = projectMember ? ["p-1"] : [];
            // The actor's own task is t-1 (task A) only when t-2 (task B) is not theirs.
            w.tasks[0]!.assigneeId = ownTask ? SOMEONE : uid;
            w.tasks[1]!.assigneeId = ownTask ? uid : SOMEONE;
          };
          for (const c of TASK_SCOPE_CASES) {
            checked++;
            check(mismatches, actor, edit, { kind: c.kind, id: c.id }, c.action, expectedTaskScoped(profile, c, { ownTask, projectMember }), () =>
              `${c.kind}:${c.id} ownTask=${ownTask} projectMember=${projectMember}`,
            );
          }
        }
    report(mismatches, checked, 60);
  });

  it("version removal: every profile", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const own of isMember(profile) ? BOOLS : [false])
        for (const history of BOOLS)
          for (const current of BOOLS)
            for (const status of ["draft", "approved"] as const)
              for (const delivered of BOOLS)
                for (const workspace of WORKSPACES) {
                  const s = { own, history, current, status, delivered, workspace };
                  const actor = actorFor(profile);
                  const uid = userIdOf(actor);
                  const edit = (w: World) => {
                    base(w, workspace);
                    Object.assign(w.versions[0]!, { uploadedBy: own && uid ? uid : SOMEONE, hasHistory: history });
                    Object.assign(w.deliverables[0]!, {
                      currentVersionId: current ? "v-1" : "v-other",
                      status,
                      delivered,
                    });
                  };
                  checked++;
                  check(mismatches, actor, edit, { kind: "version", id: "v-1" }, "delete_version", expectedVersionDelete(profile, s), () =>
                    JSON.stringify(s),
                  );
                }
    report(mismatches, checked, 500);
  });

  it("projects: every profile, assigned or not", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const assigned of BOOLS)
        for (const workspace of WORKSPACES) {
          const actor = actorFor(profile);
          const scoped = profile === "editor" || profile === "scriptwriter" || profile === "client";
          const edit = (w: World) => {
            base(w, workspace);
            if (scoped) w.memberProjectIds = assigned ? ["p-1"] : [];
            // No task in the project is theirs, so only the assignment counts.
            w.tasks.forEach((t) => (t.assigneeId = SOMEONE));
          };
          for (const action of Object.keys(PROJECT_RULES) as (keyof typeof PROJECT_RULES)[]) {
            checked++;
            check(mismatches, actor, edit, { kind: "project", id: "p-1" }, action, expectedProject(profile, action, assigned, workspace), () =>
              `assigned=${assigned} ${workspace}`,
            );
          }
        }
    report(mismatches, checked, 500);
  });

  it("containers of the hierarchy: every profile, whatever lies below", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const below of CONTAINER_CASES)
        for (const workspace of WORKSPACES) {
          const actor = actorFor(profile);
          for (const action of Object.keys(CONTAINER_RULES) as (keyof typeof CONTAINER_RULES)[]) {
            checked++;
            check(
              mismatches,
              actor,
              containerWorld(below, workspace)(actor),
              { kind: "project_container", id: "pc-1" },
              action,
              expectedContainer(profile, action, below, workspace),
              () => `${below.label} ${workspace}`,
            );
          }
        }
    report(mismatches, checked, 360);
  });

  it("a client's own client is checked again, whatever the loader says", () => {
    const edit = (w: World) => void Object.assign(w.containers[0]!, { clientId: "c-2", leadsToWork: true });
    expect(authorize(ctxFor(client(), edit), { kind: "project_container", id: "pc-1" }, "view")).toMatchObject({ status: 404 });
  });

  it("raw folders and files: every profile, however they have the project", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const item of RAW_CASES)
        for (const workspace of WORKSPACES)
          for (const { ref, action } of rawActions) {
            const actor = actorFor(profile);
            checked++;
            check(mismatches, actor, rawWorld(item, workspace)(actor), ref, action, expectedRaw(profile, ref.kind, action, item, workspace), () =>
              `${ref.kind} ${item.label} ${workspace}`,
            );
          }
    report(mismatches, checked, 1800);
  });

  it("scripts: every profile, whoever may view it", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const c of SCRIPT_CASES)
        for (const archived of BOOLS)
          for (const history of BOOLS)
            for (const workspace of WORKSPACES)
              for (const action of Object.keys(SCRIPT_RULES) as (keyof typeof SCRIPT_RULES)[]) {
                const actor = actorFor(profile);
                const s = { archived, history, workspace };
                check(mismatches, actor, scriptWorld(c, s)(actor), SCRIPT, action, expectedScript(profile, action, c, s), () =>
                  `${c.label} ${JSON.stringify(s)}`,
                );
                checked++;
              }
    report(mismatches, checked, 11_000);
  });

  it("script versions: every profile", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES) {
      const member = isMember(profile);
      for (const sit of SCRIPT_VERSION_SITUATIONS)
        for (const clientVisible of BOOLS)
          for (const clientDownload of BOOLS)
            for (const archived of BOOLS)
              for (const project of profile === "client" ? (["granted", "other", null] as const) : (["granted", null] as const))
                for (const seat of sit.request ? SEATS : (["none"] as const))
                  for (const publisher of member ? BOOLS : [false])
                    for (const requester of member && sit.request ? BOOLS : [false])
                      for (const workspace of WORKSPACES)
                        for (const link of profile === "guest" ? LINKS : [DEFAULT_LINK])
                          for (const verified of profile === "guest" ? BOOLS : [true]) {
                            const s = { ...sit, clientVisible, clientDownload, archived, project, seat, publisher, requester, workspace, link, verified };
                            const actor = actorFor(profile, verified);
                            const edit = scriptVersionWorld(s)(actor);
                            for (const action of SCRIPT_VERSION_ACTIONS) {
                              check(mismatches, actor, edit, SCRIPT_VERSION, action, expectedScriptVersion(profile, action, s), () => JSON.stringify(s));
                              checked++;
                            }
                          }
    }
    report(mismatches, checked, 300_000);
  }, 60_000);

  it("reviews of a script: read and run like those of a video, and a hidden one is unknown", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const stage of ["internal", "client"] as const)
        for (const requester of isMember(profile) ? BOOLS : [false])
          for (const workspace of WORKSPACES)
            for (const action of ["view", "cancel_request", "amend_reviewers"] as const) {
              const actor = actorFor(profile);
              const edit = (w: World) => {
                base(w, workspace);
                scriptLink(w);
                const r = w.requests.find((request) => request.id === "r-s1")!;
                r.stage = stage;
                r.requestedBy = requester ? userIdOf(actor)! : SOMEONE;
              };
              const expected = expectedRequest(profile, action, { stage, status: "open", requester, workspace });
              check(mismatches, actor, edit, { kind: "review_request", id: "r-s1" }, action, expected === "visibility" ? "not_found" : expected, () =>
                JSON.stringify({ stage, requester, workspace }),
              );
              checked++;
            }
    report(mismatches, checked, 200);
  });

  it("comments on a script: every profile", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const on of ["version", "draft"] as const)
        for (const audience of on === "draft" ? (["internal"] as const) : (["internal", "client"] as const))
          for (const deleted of BOOLS)
            for (const own of BOOLS)
              for (const workspace of WORKSPACES)
                for (const link of profile === "guest" ? LINKS : [DEFAULT_LINK])
                  for (const action of Object.keys(COMMENT_RULES) as (keyof typeof COMMENT_RULES)[]) {
                    const actor = actorFor(profile);
                    const s = { on, audience, deleted, own: own && profile !== "guest", workspace, link };
                    check(mismatches, actor, scriptCommentWorld(s)(actor), { kind: "comment", id: "c-x" }, action, expectedScriptComment(profile, action, s), () =>
                      JSON.stringify(s),
                    );
                    checked++;
                  }
    report(mismatches, checked, 2_000);
  });

  it("restore: every profile, however they have what was deleted", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const item of DELETED_CASES)
        for (const workspace of WORKSPACES) {
          const actor = actorFor(profile);
          checked++;
          check(mismatches, actor, deletedWorld(item, workspace)(actor), DELETED, "restore", expectedRestore(profile, item, workspace), () =>
            `${item.label} ${workspace}`,
          );
        }
    report(mismatches, checked, 150);
  });

  it("the raw action of a project is asked for, never listed: `_perm` of a project is a frozen answer (#67)", () => {
    const project = { kind: "project", id: "p-1" } as const;
    expect(authorize(ctxFor(pm()), project, "assign_raw")).toEqual({ allow: true });
    const { actions, denied } = allowedActions(ctxFor(pm()), project);
    expect(actions).not.toContain("assign_raw");
    expect(allowedActions(ctxFor(editor()), project).denied).not.toHaveProperty("assign_raw");
    expect(denied).toEqual({});
  });

  it("on a project, `assign` answers for `assign_raw`: the web app reads the one that is listed", () => {
    const project = { kind: "project", id: "p-1" } as const;
    for (const profile of PROFILES)
      for (const workspace of WORKSPACES) {
        const ctx = ctxFor(actorFor(profile), (w) => base(w, workspace));
        expect(authorize(ctx, project, "assign_raw"), `${profile} ${workspace}`).toEqual(authorize(ctx, project, "assign"));
      }
  });

  it("the workspace: every profile", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const workspace of WORKSPACES) {
        const actor = actorFor(profile);
        for (const action of Object.keys(WORKSPACE_RULES) as (keyof typeof WORKSPACE_RULES)[]) {
          checked++;
          // Asked on its own kind, so the workspace's `_perm` does not grow by it.
          const kind = action === "save_view_preferences" ? "own_view" : "workspace";
          check(mismatches, actor, (w) => base(w, workspace), { kind, id: WS }, action, expectedWorkspace(profile, action, workspace), () =>
            workspace,
          );
        }
      }
    report(mismatches, checked, 400);
  });

  it("members: every profile", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const role of MEMBER_TARGET_ROLES)
        for (const workspace of WORKSPACES) {
          const actor = actorFor(profile);
          const edit = (w: World) => {
            base(w, workspace);
            w.members[0]!.role = role;
          };
          for (const action of ["update_member", "remove_member"] as const) {
            checked++;
            check(mismatches, actor, edit, { kind: "member", id: "m-ed" }, action, expectedMember(profile, action, role, workspace), () =>
              `${role} ${workspace}`,
            );
          }
        }
    report(mismatches, checked, 200);
  });

  it("payout requests: every profile (D13)", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const status of ["pending", "approved", "paid", "rejected", "cancelled"] as const)
        for (const self of isMember(profile) ? BOOLS : [false])
          for (const owners of [1, 2] as const)
            for (const workspace of WORKSPACES) {
              const s: PayoutState = { status, self, owners, workspace };
              const actor = actorFor(profile);
              const uid = userIdOf(actor);
              const edit = (w: World) => {
                base(w, workspace);
                w.payouts[0]!.status = status;
                w.payouts[0]!.requesterId = self && uid ? uid : IDS.otherEditor;
                w.workspace.ownerUserIds = owners === 1 ? [IDS.owner] : [IDS.owner, "u-second-owner"];
              };
              for (const action of ["view", "payout_settle", "payout_reject"] as const) {
                checked++;
                check(mismatches, actor, edit, { kind: "payout_request", id: "po-1" }, action, expectedPayout(profile, action, s), () =>
                  JSON.stringify(s),
                );
              }
            }
    report(mismatches, checked, 300);
  });
});

/** The HTTP answer (§5.4) for one profile in the default world. */
function answer(profile: Profile, edit: (actor: Actor) => (w: World) => void, ref: ResourceRef, action: Action) {
  const actor = actorFor(profile);
  const decision = authorize(ctxFor(actor, edit(actor)), ref, action);
  return decision.allow ? "allowed" : httpDenial(decision);
}

const downloadFlags =
  (clientDownload: boolean, canDownload: boolean) =>
  (actor: Actor): ((w: World) => void) =>
    scenario({ clientDownload, link: { ...DEFAULT_LINK, canDownload } })(actor);

/** The version is internal; a sibling keeps the deliverable itself visible. */
const internalVersion = (actor: Actor) => (w: World) => {
  scenario({ clientVisible: false })(actor)(w);
  w.deliverables[0]!.hasClientVisibleVersion = true;
};

const deliverableWith =
  (patch: Partial<World["deliverables"][number]>, workspace: VersionState["workspace"] = "active") =>
  () =>
  (w: World) => {
    w.workspace.status = workspace;
    Object.assign(w.deliverables[0]!, patch);
  };

describe("generated permission matrix: storyboards", () => {
  it("the live board and the right to make one", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const access of STORYBOARD_ACCESS)
        for (const archived of BOOLS)
          for (const history of BOOLS)
            for (const workspace of WORKSPACES)
              for (const action of Object.keys(STORYBOARD_RULES) as (keyof typeof STORYBOARD_RULES)[]) {
                const actor = actorFor(profile);
                const s = { archived, history, workspace };
                check(mismatches, actor, boardWorld(access, s)(actor), BOARD, action, expectedStoryboard(profile, action, access, s), () => `${access} ${JSON.stringify(s)}`);
                checked++;
              }
    report(mismatches, checked, 2500);

    for (const profile of PROFILES)
      for (const access of STORYBOARD_ACCESS) {
        const actor = actorFor(profile);
        const decision = authorize(ctxFor(actor, boardWorld(access)(actor)), PROJECT, "create_storyboard");
        const staff = profile === "owner" || profile === "pm" || ((profile === "editor" || profile === "scriptwriter") && access === "assigned");
        expect([profile, access, decision.allow]).toEqual([profile, access, staff]);
      }
  });

  it("a published version of a board", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const sit of SCRIPT_VERSION_SITUATIONS.filter((s) => s.published))
        for (const access of profile === "editor" || profile === "scriptwriter" ? STORYBOARD_ACCESS : (["assigned"] as const))
          for (const clientVisible of BOOLS)
            for (const archived of BOOLS)
              for (const project of profile === "client" ? (["granted", "other"] as const) : (["granted"] as const))
                for (const seat of sit.request ? SEATS : (["none"] as const))
                  for (const publisher of isMember(profile) ? BOOLS : [false])
                    for (const requester of isMember(profile) && sit.request ? BOOLS : [false])
                      for (const workspace of WORKSPACES)
                        for (const link of profile === "guest" ? LINKS : [DEFAULT_LINK])
                          for (const verified of profile === "guest" ? BOOLS : [true])
                            for (const clientDownload of BOOLS) {
                              const s: StoryboardVersionState = { review: sit.review, request: sit.request, access, clientVisible, archived, project, seat, publisher, requester, workspace, link, verified, clientDownload };
                              const actor = actorFor(profile, verified);
                              const edit = boardVersionWorld(s)(actor);
                              for (const action of SCRIPT_VERSION_ACTIONS) {
                                check(mismatches, actor, edit, BOARD_VERSION, action, expectedStoryboardVersion(profile, action, s), () => JSON.stringify(s));
                                checked++;
                              }
                            }
    report(mismatches, checked, 50_000);
  });
});

describe("generated permission matrix: canvases", () => {
  it("the live board", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const access of STORYBOARD_ACCESS)
        for (const workspace of WORKSPACES)
          for (const action of Object.keys(CANVAS_RULES) as (keyof typeof CANVAS_RULES)[]) {
            const actor = actorFor(profile);
            check(mismatches, actor, canvasWorld(access, workspace)(actor), CANVAS, action, expectedCanvas(profile, action, access, workspace), () => `${access} ${workspace}`);
            checked++;
          }
    report(mismatches, checked, 300);
  });

  it("a publication of one", () => {
    const mismatches: Mismatch[] = [];
    let checked = 0;
    for (const profile of PROFILES)
      for (const access of profile === "editor" || profile === "scriptwriter" ? STORYBOARD_ACCESS : (["assigned"] as const))
        for (const project of profile === "client" ? (["granted", "other"] as const) : (["granted"] as const))
          for (const current of BOOLS)
            for (const workspace of WORKSPACES)
              for (const link of profile === "guest" ? LINKS : [DEFAULT_LINK]) {
                const actor = actorFor(profile);
                const s = { access, project, current, workspace, link };
                for (const action of CANVAS_PUBLICATION_ACTIONS) {
                  check(mismatches, actor, canvasWorld(access, workspace, link, current, project)(actor), PUBLICATION, action, expectedCanvasPublication(profile, action, s), () => JSON.stringify(s));
                  checked++;
                }
              }
    report(mismatches, checked, 500);
  });

  it("a canvas link opens the published versions of its videos, and approves nothing", () => {
    const actor = actorFor("guest");
    const published = (ids: string[]) => (w: World) => {
      canvasWorld("assigned")(actor)(w);
      scenario({ review: "in_review", request: "client", seat: "pending", clientVisible: true })(actor)(w);
      Object.assign(w.shareLinks[0]!, { scopeType: "canvas", canvasProjectId: "p-1", canvasItems: new Set(ids), deliverableId: null, projectId: null });
    };
    const may = (ids: string[], ref: ResourceRef, action: Action) => authorize(ctxFor(actor, published(ids)), ref, action).allow;
    const version = { kind: "version", id: "v-1" } as const;
    expect(may(["d-1", "v-1"], version, "view")).toBe(true);
    expect(may(["d-1", "v-2"], version, "view")).toBe(false);
    expect(may(["d-2", "v-9"], DELIVERABLE, "view")).toBe(false);
    expect(may(["d-1", "v-1"], version, "approve")).toBe(false);
    expect(may(["d-1", "v-1"], PROJECT, "view")).toBe(false);
  });
});

describe("named cases, as HTTP answers", () => {
  const version: ResourceRef = { kind: "version", id: "v-1" };

  it("a client downloads once the version allows it", () => {
    expect(answer("client", downloadFlags(true, true), version, "download")).toBe("allowed");
    expect(answer("client", downloadFlags(false, true), version, "download")).toMatchObject({
      status: 403,
      reason: "role",
    });
  });

  it("a guest needs the link's can_download and the version's flag", () => {
    for (const clientDownload of BOOLS) {
      for (const canDownload of BOOLS) {
        const result = answer("guest", downloadFlags(clientDownload, canDownload), version, "download");
        if (clientDownload && canDownload) expect(result).toBe("allowed");
        else expect(result).toMatchObject({ status: 403, reason: "link_permission" });
      }
    }
  });

  it("everything of an archived video is 404 for clients and guests, whatever is asked", () => {
    const refs = [DELIVERABLE, version, { kind: "review_request", id: "r-1" }, { kind: "comment", id: "c-x" }] as const;
    const at = (isArchived: boolean) => (actor: Actor) => (w: World) => {
      scenario({ review: "in_review", request: "client", seat: "pending", clientVisible: true })(actor)(w);
      w.comments = [{ id: "c-x", versionId: "v-1", taskId: null, audience: "client", authorUserId: SOMEONE, guestIdentityId: null, deleted: false }];
      w.deliverables[0]!.isArchived = isArchived;
    };
    for (const profile of ["client", "guest"] as const) {
      for (const ref of refs) {
        expect(answer(profile, at(false), ref, "view"), `${profile} ${ref.kind}`).toBe("allowed");
        expect(answer(profile, at(true), ref, "view"), `${profile} ${ref.kind}`).toEqual({ status: 404, code: "NOT_FOUND", reason: "visibility" });
      }
      for (const action of ["download", "comment", "approve", "request_changes"] as const) {
        expect(answer(profile, at(true), version, action), `${profile} ${action}`).toMatchObject({ status: 404 });
      }
    }
  });

  it("a review of an archived video is refused by its state, for whoever may ask", () => {
    const asks = [
      ["request_review_internal", "draft", ["owner", "pm"]],
      ["request_review_client", "internal_approved", ["owner", "pm"]],
      ["send_to_client", "internal_approved", ["owner", "pm"]],
    ] as const;
    for (const [action, status, who] of asks) {
      for (const isArchived of BOOLS) {
        const edit = () => (w: World) => {
          w.requests = [];
          Object.assign(w.versions[0]!, { reviewStatus: status });
          Object.assign(w.deliverables[0]!, { status, isArchived });
        };
        const expected = isArchived ? { status: 409, code: "INVALID_TRANSITION", reason: "state" } : "allowed";
        for (const profile of who) expect(answer(profile, edit, version, action), `${action} ${profile}`).toEqual(expected);
      }
    }
  });

  it("a version that is not client-visible is 404 for clients and guests", () => {
    for (const profile of ["client", "guest"] as const) {
      expect(answer(profile, internalVersion, version, "view")).toEqual({
        status: 404,
        code: "NOT_FOUND",
        reason: "visibility",
      });
    }
  });

  it("uploading to a delivered deliverable is 409 DELIVERABLE_DELIVERED", () => {
    for (const profile of ["owner", "pm", "editor", "scriptwriter"] as const) {
      const edit = deliverableWith({ delivered: true, status: "approved" });
      expect(answer(profile, edit, { kind: "deliverable", id: "d-1" }, "upload")).toEqual({
        status: 409,
        code: "DELIVERABLE_DELIVERED",
        reason: "state",
      });
    }
  });
});

/* ------------------------------------------------------------------ */
/* Reviewable snapshot                                                 */
/* ------------------------------------------------------------------ */

const cell = (actor: Actor, edit: (w: World) => void, ref: ResourceRef, action: Action): string => {
  const decision = authorize(ctxFor(actor, edit), ref, action);
  if (decision.allow) return "✅";
  // These two commands run on a `state` denial and answer for themselves, under their locks.
  if (decision.reason === "state" && ref.kind === "deliverable" && (action === "archive" || action === "unarchive")) {
    return "state → falls through to the command: 409 INVALID_TRANSITION";
  }
  const http = httpDenial(decision);
  return `${http.reason} → ${http.status} ${http.code}`;
};

interface StateRow {
  readonly label: string;
  readonly ref: ResourceRef;
  readonly action: Action;
  readonly edit: (actor: Actor) => (w: World) => void;
}

/** One row per resource state, one column per profile. */
function stateTable(title: string, note: string, states: readonly StateRow[]): string {
  const header = `| State | ${PROFILES.join(" | ")} |\n|---|${PROFILES.map(() => "---").join("|")}|`;
  const rows = states.map(
    ({ label, ref, action, edit }) =>
      `| ${label} | ${PROFILES.map((p) => {
        const actor = actorFor(p);
        return cell(actor, edit(actor), ref, action);
      }).join(" | ")} |`,
  );
  return `### ${title}\n\n${note}\n\n${header}\n${rows.join("\n")}\n`;
}

function table(
  title: string,
  note: string,
  actions: readonly Action[],
  ref: ResourceRef,
  edit: (actor: Actor) => (w: World) => void,
): string {
  const header = `| Action | ${PROFILES.join(" | ")} |\n|---|${PROFILES.map(() => "---").join("|")}|`;
  const rows = actions.map(
    (action) =>
      `| ${action} | ${PROFILES.map((p) => {
        const actor = actorFor(p);
        return cell(actor, edit(actor), ref, action);
      }).join(" | ")} |`,
  );
  return `### ${title}\n\n${note}\n\n${header}\n${rows.join("\n")}\n`;
}

const scenario =
  (s: Partial<VersionState>) =>
  (actor: Actor): ((w: World) => void) =>
    versionWorld(actor, {
      processing: "ready",
      review: "in_review",
      request: "internal",
      clientVisible: true,
      clientDownload: false,
      seat: "pending",
      assignee: false,
      workspace: "active",
      requireInternalReview: true,
      link: DEFAULT_LINK,
      verified: true,
      ...s,
      // Only staff upload; only owners, PMs and editors request review (§5.6).
      uploader: Boolean(s.uploader) && actor.kind === "member",
      requester: Boolean(s.requester) && actor.kind === "member" && actor.role !== "scriptwriter",
    });

/** Editors and scriptwriters assigned only task A (t-1), on task B's deliverable d-3 (Q5). */
function taskScopeTable(): string {
  const profiles = ["editor", "scriptwriter"] as const;
  const header = `| Resource · action | ${profiles.map((p) => `${p}: task A only | ${p}: task B`).join(" | ")} |\n|---|${profiles.map(() => "---|---").join("|")}|`;
  const rows = TASK_SCOPE_CASES.map((c) => {
    const cells = profiles.flatMap((p) => {
      const actor = actorFor(p);
      const uid = userIdOf(actor)!;
      return [false, true].map((ownTaskB) =>
        cell(
          actor,
          (w) => {
            w.memberProjectIds = [];
            w.tasks[0]!.assigneeId = ownTaskB ? SOMEONE : uid;
            w.tasks[1]!.assigneeId = ownTaskB ? uid : SOMEONE;
          },
          { kind: c.kind, id: c.id },
          c.action,
        ),
      );
    });
    return `| ${c.kind} ${c.id} · ${c.action} | ${cells.join(" | ")} |`;
  });
  return `### Task-scoped access (Q5)\n\nNo project assignment. "task A only": the actor is assigned t-1 and acts on t-2's resources; "task B": the actor is assigned t-2.\n\n${header}\n${rows.join("\n")}\n`;
}

/** An editor or scriptwriter with no project assignment, holding the deliverable's task (t-1), on its open request. */
function taskScopedRequestTable(): string {
  const ref = { kind: "review_request", id: "r-1" } as const;
  const scoped =
    (requester: boolean) =>
    (actor: Actor) =>
    (w: World): void => {
      scenario({ requester })(actor)(w);
      const uid = userIdOf(actor);
      if (actor.kind !== "member" || (actor.role !== "editor" && actor.role !== "scriptwriter")) return;
      w.memberProjectIds = [];
      w.tasks[0]!.assigneeId = uid!;
    };
  return stateTable(
    "Review request: task-scoped editor or scriptwriter (Q5)",
    "Editors and scriptwriters have no project assignment and hold the deliverable's task. \"Own request\": they asked for it (a scriptwriter never does).",
    (["cancel_request", "amend_reviewers"] as const).flatMap((action) => [
      { label: `${action}, own request`, ref, action, edit: scoped(true) },
      { label: `${action}, someone else's`, ref, action, edit: scoped(false) },
    ]),
  );
}

const WORKSPACE: ResourceRef = { kind: "workspace", id: WS };
const DELIVERABLE: ResourceRef = { kind: "deliverable", id: "d-1" };
const TASK: ResourceRef = { kind: "task", id: "t-1" };
const PROJECT: ResourceRef = { kind: "project", id: "p-1" };
const LINK: ResourceRef = { kind: "share_link", id: "l-1" };
const PAYOUT: ResourceRef = { kind: "payout_request", id: "po-1" };

const taskWith =
  (category: (typeof TASK_CATEGORIES)[number], workspace: VersionState["workspace"] = "active") =>
  () =>
  (w: World) => {
    w.workspace.status = workspace;
    w.tasks[0]!.category = category;
  };

const linkWith =
  (status: "active" | "revoked" | "expired", workspace: VersionState["workspace"] = "active") =>
  () =>
  (w: World) => {
    w.workspace.status = workspace;
    w.shareLinks[0]!.status = status;
  };

const payoutWith =
  (
    status: PayoutState["status"],
    { self = false, owners = 1, workspace = "active" as VersionState["workspace"] } = {},
  ) =>
  (actor: Actor) =>
  (w: World) => {
    const uid = userIdOf(actor);
    w.workspace.status = workspace;
    w.payouts[0]!.status = status;
    w.payouts[0]!.requesterId = self && uid ? uid : IDS.otherEditor;
    w.workspace.ownerUserIds = owners === 1 ? [IDS.owner] : [IDS.owner, "u-second-owner"];
  };

const createdBy =
  (
    own: boolean,
    patch: Partial<World["deliverables"][number]> = {},
    workspace: VersionState["workspace"] = "active",
  ) =>
  (actor: Actor) =>
  (w: World) => {
    w.workspace.status = workspace;
    Object.assign(w.deliverables[0]!, {
      status: "draft",
      hasHistory: false,
      createdById: own ? (userIdOf(actor) ?? SOMEONE) : SOMEONE,
      ...patch,
    });
  };

function downloadTable(): string {
  return stateTable(
    "Download: version flag and link permission",
    "A client needs the version's `client_download_enabled`; a guest needs that flag and the link's `can_download`.",
    BOOLS.flatMap((flag) =>
      BOOLS.map((canDownload) => ({
        label: `client_download_enabled=${flag}, can_download=${canDownload}`,
        ref: { kind: "version", id: "v-1" } as const,
        action: "download" as const,
        edit: downloadFlags(flag, canDownload),
      })),
    ),
  );
}

function actionTables(): string[] {
  const approved = { status: "approved" } as const;
  const on = (ref: ResourceRef, action: Action) => (label: string, edit: StateRow["edit"]) => ({
    label,
    ref,
    action,
    edit,
  });

  const sendVersion = on({ kind: "version", id: "v-1" }, "send_to_client");
  const readyToSend = (isArchived: boolean) => () => (w: World) => {
    w.requests = [];
    Object.assign(w.versions[0]!, { reviewStatus: "internal_approved", isClientVisible: false });
    Object.assign(w.deliverables[0]!, { status: "internal_approved", isArchived });
  };
  const askInside = on({ kind: "version", id: "v-1" }, "request_review_internal");
  const askClient = on({ kind: "version", id: "v-1" }, "request_review_client");
  const readyToAsk = (isArchived: boolean) => () => (w: World) => {
    w.requests = [];
    Object.assign(w.versions[0]!, { reviewStatus: "draft" });
    Object.assign(w.deliverables[0]!, { status: "draft", isArchived });
  };
  const deliver = on(DELIVERABLE, "deliver");
  const deliverTask = on(TASK, "deliver");
  const reopen = on(DELIVERABLE, "reopen");
  const reopenTask = on(TASK, "reopen");
  const archive = on(DELIVERABLE, "archive");
  const archiveTask = on(TASK, "archive");
  const unarchive = on(DELIVERABLE, "unarchive");
  const remove = on(DELIVERABLE, "delete_deliverable");
  const revoke = on(LINK, "share_link_revoke");
  const settle = on(PAYOUT, "payout_settle");

  return [
    stateTable("request_review_*", "Nothing is asked of an archived video, by either route.", [
      askInside("version draft", readyToAsk(false)),
      askInside("version draft, deliverable archived", readyToAsk(true)),
      askClient("version internal_approved", readyToSend(false)),
      askClient("version internal_approved, deliverable archived", readyToSend(true)),
    ]),
    stateTable("send_to_client", "PM or owner, a version approved inside, of a video that is not archived.", [
      sendVersion("version internal_approved", readyToSend(false)),
      sendVersion("version internal_approved, deliverable archived", readyToSend(true)),
    ]),
    stateTable("deliver", "PM or owner, once approved (F8).", [
      deliver("deliverable approved", deliverableWith(approved)),
      deliver("deliverable in_review", deliverableWith({ status: "in_review" })),
      deliver("deliverable delivered", deliverableWith({ ...approved, delivered: true })),
      deliver("deliverable archived", deliverableWith({ ...approved, isArchived: true })),
      deliver("deliverable approved, read_only", deliverableWith(approved, "read_only")),
      ...TASK_CATEGORIES.map((c) => deliverTask(`task ${c}`, taskWith(c))),
    ]),
    stateTable("reopen", "PM or owner, from delivered (§4.3).", [
      reopen("deliverable delivered", deliverableWith({ ...approved, delivered: true })),
      reopen("deliverable not delivered", deliverableWith(approved)),
      reopen("deliverable delivered, read_only", deliverableWith({ ...approved, delivered: true }, "read_only")),
      ...TASK_CATEGORIES.map((c) => reopenTask(`task ${c}`, taskWith(c))),
    ]),
    stateTable("archive", "PM or owner, from anything not yet archived.", [
      archive("deliverable active", deliverableWith({})),
      archive("deliverable archived", deliverableWith({ isArchived: true })),
      archive("deliverable active, read_only", deliverableWith({}, "read_only")),
      ...TASK_CATEGORIES.map((c) => archiveTask(`task ${c}`, taskWith(c))),
    ]),
    stateTable("unarchive", "PM or owner, only an archived deliverable.", [
      unarchive("deliverable archived", deliverableWith({ isArchived: true })),
      unarchive("deliverable active", deliverableWith({})),
      unarchive("deliverable archived, read_only", deliverableWith({ isArchived: true }, "read_only")),
    ]),
    stateTable(
      "delete_deliverable",
      "PM, owner, or the creator, while it is not approved or delivered and has no review request or ledger row. Otherwise archive.",
      [
        remove("created by the actor, no history", createdBy(true)),
        remove("created by someone else", createdBy(false)),
        remove("approved", createdBy(true, { status: "approved" })),
        remove("delivered", createdBy(true, { delivered: true })),
        remove("has a review request", createdBy(true, { hasHistory: true })),
        remove("has a ledger row", createdBy(true, { hasHistory: true, hasLedgerEntries: true })),
        remove("no history, read_only", createdBy(true, {}, "read_only")),
        remove("no history, suspended", createdBy(true, {}, "suspended")),
      ],
    ),
    stateTable("share_link_create", "PM or owner only (§5.5 #2).", [
      { label: "on a deliverable", ref: DELIVERABLE, action: "share_link_create", edit: deliverableWith({}) },
      { label: "on a project", ref: PROJECT, action: "share_link_create", edit: deliverableWith({}) },
      { label: "on a deliverable, read_only", ref: DELIVERABLE, action: "share_link_create", edit: deliverableWith({}, "read_only") },
    ]),
    stateTable("set_payable_editor", "PM or owner, whatever the deliverable's state; blocked while read-only (A8, D6).", [
      { label: "deliverable draft", ref: DELIVERABLE, action: "set_payable_editor", edit: deliverableWith({}) },
      { label: "deliverable approved", ref: DELIVERABLE, action: "set_payable_editor", edit: deliverableWith(approved) },
      { label: "deliverable draft, read_only", ref: DELIVERABLE, action: "set_payable_editor", edit: deliverableWith({}, "read_only") },
    ]),
    stateTable("share_link_revoke", "PM or owner; still allowed in a read-only workspace (§5.7).", [
      revoke("link active", linkWith("active")),
      revoke("link revoked", linkWith("revoked")),
      revoke("link expired", linkWith("expired")),
      revoke("link active, read_only", linkWith("active", "read_only")),
      revoke("link active, suspended", linkWith("active", "suspended")),
    ]),
    stateTable("billing_pay", "Owner only; still allowed in a read-only workspace (§5.7).", [
      { label: "active", ref: WORKSPACE, action: "billing_pay", edit: deliverableWith({}) },
      { label: "read_only", ref: WORKSPACE, action: "billing_pay", edit: deliverableWith({}, "read_only") },
      { label: "suspended", ref: WORKSPACE, action: "billing_pay", edit: deliverableWith({}, "suspended") },
    ]),
    stateTable("billing_purchase_storage", "Owner only; still allowed in a read-only workspace (§5.7).", [
      { label: "active", ref: WORKSPACE, action: "billing_purchase_storage", edit: deliverableWith({}) },
      { label: "read_only", ref: WORKSPACE, action: "billing_purchase_storage", edit: deliverableWith({}, "read_only") },
      { label: "suspended", ref: WORKSPACE, action: "billing_purchase_storage", edit: deliverableWith({}, "suspended") },
    ]),
    stateTable("payout_settle", "Owner only; D13 for an owner's own request. The request is someone else's unless stated.", [
      settle("pending", payoutWith("pending")),
      settle("approved", payoutWith("approved")),
      settle("paid", payoutWith("paid")),
      settle("rejected", payoutWith("rejected")),
      settle("cancelled", payoutWith("cancelled")),
      settle("pending, own request, only owner", payoutWith("pending", { self: true })),
      settle("pending, own request, two owners", payoutWith("pending", { self: true, owners: 2 })),
      settle("pending, read_only", payoutWith("pending", { workspace: "read_only" })),
    ]),
  ];
}

it("permission-matrix.md matches the rules", async () => {
  const md = [
    "# Permission matrix (generated)",
    "",
    "Generated by `test/matrix.test.ts` from `authorize`. Do not edit by hand: run",
    "`pnpm --filter @repo/authz test -u` after a deliberate rule change and review the diff.",
    "",
    "Editors and scriptwriters are assigned to the project; the client holds a grant; the guest",
    "is verified on a review link that allows comment, approve and download. A cell shows ✅ or",
    "`reason → HTTP status and code` (`httpDenial`, §5.4).",
    "",
    table(
      "Version: internal review open",
      "The actor holds a pending seat on the open internal request and did not upload the version.",
      VERSION_ACTIONS,
      { kind: "version", id: "v-1" },
      scenario({}),
    ),
    table(
      "Version: client review open",
      "The actor holds a pending seat on the open client-stage request.",
      ["approve", "request_changes", "download"],
      { kind: "version", id: "v-1" },
      scenario({ request: "client" }),
    ),
    table(
      "Version: client review open, version not client-visible (Invariant 13)",
      "The actor holds a pending seat on the open client-stage request, on a version the client may not see.",
      ["approve", "request_changes"],
      { kind: "version", id: "v-1" },
      scenario({ request: "client", clientVisible: false }),
    ),
    table(
      "Version: seat already decided, request still open (ALL)",
      "The actor has decided on the open client-stage request, which still waits for others.",
      ["approve", "request_changes"],
      { kind: "version", id: "v-1" },
      scenario({ request: "client", seat: "approved" }),
    ),
    table(
      "Version: uploader, internal review open",
      "Staff uploaded the version (owners, PMs and editors also requested the review) and hold a pending seat.",
      ["approve", "request_review_internal", "cancel_request", "amend_reviewers"],
      { kind: "version", id: "v-1" },
      scenario({ uploader: true, requester: true }),
    ),
    table(
      "Version: draft, ready, no request",
      "Staff uploaded the version.",
      ["request_review_internal", "request_review_client", "send_to_client", "set_client_visible", "approve"],
      { kind: "version", id: "v-1" },
      scenario({ review: "draft", request: null, seat: "none", uploader: true }),
    ),
    table(
      "Version: client seat on an internal-stage request (Q2)",
      "The actor holds a pending seat on the open **internal** request. Clients and guests decide only at the client stage.",
      ["view", "approve", "request_changes"],
      { kind: "version", id: "v-1" },
      scenario({}),
    ),
    table(
      "Review request: internal stage (Q2)",
      "Reading an internal-stage request: clients and guests get 404.",
      ["view", "cancel_request", "amend_reviewers"],
      { kind: "review_request", id: "r-1" },
      scenario({}),
    ),
    taskScopeTable(),
    taskScopedRequestTable(),
    downloadTable(),
    table(
      "Workspace: actions no single row decides (A5.3b)",
      "What a role may do in an active workspace.",
      Object.keys(WORKSPACE_RULES).filter((action) => action !== "save_view_preferences") as (keyof typeof WORKSPACE_RULES)[],
      { kind: "workspace", id: WS },
      () => () => {},
    ),
    table(
      "Workspace: read-only",
      "The same actions with the workspace in `read_only` (§5.7).",
      Object.keys(WORKSPACE_RULES).filter((action) => action !== "save_view_preferences") as (keyof typeof WORKSPACE_RULES)[],
      { kind: "workspace", id: WS },
      () => (w) => {
        w.workspace.status = "read_only";
      },
    ),
    ...(["active", "read_only"] as const).map((workspace) =>
      table(
        `One's own view preferences${workspace === "read_only" ? ": read-only workspace" : ""} (MASTER P3-A2)`,
        "Anyone in the workspace, about their own saved views; a guest has none.",
        ["save_view_preferences"],
        { kind: "own_view", id: WS },
        () => (w) => {
          w.workspace.status = workspace;
        },
      ),
    ),
    table(
      "Project: assigned (A5.3b)",
      "Editors and scriptwriters are assigned to the project; the client holds a grant.",
      Object.keys(PROJECT_RULES) as (keyof typeof PROJECT_RULES)[],
      { kind: "project", id: "p-1" },
      () => () => {},
    ),
    ...(["active", "read_only"] as const).map((workspace) =>
      stateTable(
        `Container of the hierarchy${workspace === "read_only" ? ": read-only workspace" : ""} (FH §3)`,
        "What lies below it decides who sees it. Creating one is `manage_projects` on the workspace.",
        CONTAINER_CASES.flatMap((below) =>
          (Object.keys(CONTAINER_RULES) as (keyof typeof CONTAINER_RULES)[]).map((action) => ({
            label: `${below.label}: ${action}`,
            ref: { kind: "project_container", id: "pc-1" } as const,
            action,
            edit: containerWorld(below, workspace),
          })),
        ),
      ),
    ),
    ...(["active", "read_only"] as const).map((workspace) =>
      stateTable(
        `Raw folder and file${workspace === "read_only" ? ": read-only workspace" : ""} (FH §9)`,
        "How the person has the project, and whether the item is theirs or assigned to them.",
        RAW_CASES.flatMap((item) =>
          rawActions.map(({ ref, action }) => ({
            label: `${ref.kind === "raw_folder" ? "folder" : "file"} ${item.label}: ${action}`,
            ref,
            action,
            edit: rawWorld(item, workspace),
          })),
        ),
      ),
    ),
    ...(["active", "read_only"] as const).map((workspace) =>
      stateTable(
        `Restore${workspace === "read_only" ? ": read-only workspace" : ""} (MASTER P3-A2)`,
        "Owners, PMs, and whoever deleted it while they still see where it was.",
        DELETED_CASES.map((item) => ({ label: item.label, ref: DELETED, action: "restore" as const, edit: deletedWorld(item, workspace) })),
      ),
    ),
    stateTable(
      "Script: who may view it (SCRIPTS-V2 §3)",
      "How the person has the script. A hidden one answers as an unknown id does. Clients and guests never see the live draft.",
      SCRIPT_CASES.map((c) => ({ label: c.label, ref: SCRIPT, action: "view" as const, edit: scriptWorld(c) })),
    ),
    ...(
      [
        ["Script: someone else's, open to the workspace", { own: false }, {}],
        ["Script: their own", { own: true }, {}],
        ["Script: their own, reviewed", { own: true }, { history: true }],
        ["Script: their own, archived", { own: true }, { archived: true }],
        ["Script: their own, read-only workspace", { own: true }, { workspace: "read_only" }],
      ] as const
    ).map(([title, c, s]) =>
      table(
        `${title} (SCRIPTS-V2 §3)`,
        "What each role may do with the live script.",
        Object.keys(SCRIPT_RULES) as (keyof typeof SCRIPT_RULES)[],
        SCRIPT,
        scriptWorld({ visibility: "workspace", project: null, member: false, ...c }, s),
      ),
    ),
    ...(
      [
        ["Script version: internal review open", "The actor holds a pending seat and did not publish it.", {}],
        ["Script version: client review open", "The actor holds a pending seat on the open client-stage request.", { request: "client" }],
        ["Script version: its publisher, internal review open", "Staff published it, asked for the review and hold a pending seat.", { publisher: true, requester: true }],
        ["Script version: published, no request", "Staff published it. No internal review has to come first.", { review: "draft", request: null, seat: "none", publisher: true }],
        ["Script version: published by someone else, no request", "Only managers ask for its review.", { review: "draft", request: null, seat: "none" }],
        ["Script version: a snapshot", "Made by a restore or before 0027. It is read, and nothing else.", { published: false, review: "draft", request: null, seat: "none", publisher: true }],
        ["Script version: not shown to the client", "Another version may be; this one is not.", { clientVisible: false }],
        ["Script version: of an archived script", "Published, no request.", { archived: true, review: "draft", request: null, seat: "none", publisher: true }],
        ["Script version: of a script without a project", "Client-visible. Only a link opens it outside.", { project: null, request: "client" }],
        ["Script version: read-only workspace", "As the first table, with the workspace in `read_only`.", { workspace: "read_only" }],
      ] as const
    ).map(([title, note, s]) =>
      table(`${title} (SCRIPTS-V2 §3)`, note, SCRIPT_VERSION_ACTIONS, SCRIPT_VERSION, (actor) =>
        scriptVersionWorld({
          published: true,
          review: "in_review",
          request: "internal",
          clientVisible: true,
          clientDownload: false,
          archived: false,
          project: "granted",
          seat: "pending",
          workspace: "active",
          link: DEFAULT_LINK,
          verified: true,
          ...s,
          publisher: "publisher" in s && actor.kind === "member",
          requester: "requester" in s && actor.kind === "member" && actor.role !== "editor",
        })(actor),
      ),
    ),
    stateTable(
      "Comment on a script (SCRIPTS-V2 §3)",
      "On a published version, or the team's own beside the live draft.",
      (
        [
          ["read, version, client audience", "view", {}],
          ["read, version, internal", "view", { audience: "internal" }],
          ["read, live draft", "view", { on: "draft", audience: "internal" }],
          ["reply, version, client audience", "comment", {}],
          ["resolve, someone else's", "resolve", {}],
          ["resolve, own", "resolve", { own: true }],
          ["resolve, live draft", "resolve", { on: "draft", audience: "internal" }],
          ["change its audience, version", "change_audience", {}],
          ["change its audience, live draft", "change_audience", { on: "draft", audience: "internal" }],
        ] as const
      ).map(([label, action, s]) => ({ label, ref: { kind: "comment", id: "c-x" } as const, action, edit: scriptCommentWorld(s) })),
    ),
    ...(
      [
        ["Storyboard: in an assigned project", "assigned", {}],
        ["Storyboard: reviewed", "assigned", { history: true }],
        ["Storyboard: archived", "assigned", { archived: true }],
        ["Storyboard: only a task in its project", "task", {}],
      ] as const
    ).map(([title, access, s]) =>
      table(`${title} (STORYBOARDS-PLAN §3)`, "What each role may do with the live board.", Object.keys(STORYBOARD_RULES) as (keyof typeof STORYBOARD_RULES)[], BOARD, boardWorld(access, s)),
    ),
    ...(
      [
        ["Storyboard version: internal review open", "The actor holds a pending seat and did not publish it.", {}],
        ["Storyboard version: client review open", "The actor holds a pending seat on the open client-stage request.", { request: "client" }],
        ["Storyboard version: its publisher, internal review open", "Staff published it, asked for the review and hold a pending seat.", { publisher: true, requester: true }],
        ["Storyboard version: published, no request", "Staff published it. No internal review has to come first.", { review: "draft", request: null, seat: "none", publisher: true }],
        ["Storyboard version: not shown to the client", "Another version may be; this one is not.", { clientVisible: false }],
      ] as const
    ).map(([title, note, s]) =>
      table(`${title} (STORYBOARDS-PLAN §3)`, note, SCRIPT_VERSION_ACTIONS, BOARD_VERSION, (actor) =>
        boardVersionWorld({
          review: "in_review",
          request: "internal",
          clientVisible: true,
          clientDownload: false,
          archived: false,
          project: "granted",
          access: "assigned",
          seat: "pending",
          workspace: "active",
          link: DEFAULT_LINK,
          verified: true,
          ...s,
          publisher: "publisher" in s && actor.kind === "member",
          requester: "requester" in s && actor.kind === "member",
        })(actor),
      ),
    ),
    stateTable("Share links and what they do not open (SCRIPTS-V2 §3)", "The guest holds the link named first.", [
      { label: "a video link, on a published version of a script", ref: SCRIPT_VERSION, action: "view", edit: () => () => {} },
      { label: "a script link, on the video of the same project", ref: { kind: "version", id: "v-1" }, action: "view", edit: () => scriptLink },
      { label: "a script link, on the project", ref: PROJECT, action: "view", edit: () => scriptLink },
      { label: "a script link, on the live script", ref: SCRIPT, action: "view", edit: () => scriptLink },
      { label: "a script link, on itself", ref: LINK, action: "view", edit: () => scriptLink },
      { label: "a script link: share_link_revoke", ref: LINK, action: "share_link_revoke", edit: () => scriptLink },
    ]),
    ...(["update_member", "remove_member"] as const).map((action) =>
      stateTable(
        action,
        "Owner: anyone. PM: editors, scriptwriters and clients.",
        MEMBER_TARGET_ROLES.map((role) => ({
          label: `target is ${role}`,
          ref: { kind: "member", id: "m-ed" } as const,
          action,
          edit: () => (w: World) => {
            w.members[0]!.role = role;
          },
        })),
      ),
    ),
    stateTable("Task: update and delete (A5.3b)", "Editors and scriptwriters cannot delete a closed task.", [
      { label: "update, approved", ref: TASK, action: "update", edit: taskWith("approved") },
      ...TASK_CATEGORIES.map((c) => ({
        label: `delete, ${c}`,
        ref: TASK,
        action: "delete" as const,
        edit: taskWith(c),
      })),
    ]),
    stateTable(
      "delete_version",
      "PM, owner or the uploader, unless it has review history or is the current version of an approved or delivered deliverable.",
      (
        [
          ["own, no history", { own: true }],
          ["someone else's", { own: false }],
          ["own, has a review request", { own: true, history: true }],
          ["own, current version of an approved deliverable", { own: true, current: true, status: "approved" }],
          ["own, current version of a delivered deliverable", { own: true, current: true, delivered: true }],
          ["own, superseded version of an approved deliverable", { own: true, status: "approved" }],
        ] as const
      ).map(([label, c]) => ({
        label,
        ref: { kind: "version", id: "v-1" } as const,
        action: "delete_version" as const,
        edit: (actor: Actor) => (w: World) => {
          Object.assign(w.versions[0]!, {
            uploadedBy: c.own ? (userIdOf(actor) ?? SOMEONE) : SOMEONE,
            hasHistory: "history" in c,
          });
          Object.assign(w.deliverables[0]!, {
            currentVersionId: "current" in c ? "v-1" : "v-other",
            status: "status" in c ? c.status : "draft",
            delivered: "delivered" in c,
          });
        },
      })),
    ),
    stateTable(
      "Comment: resolve and reopen",
      "The `resolve` action on a comment. Clients act on their own only; editors on any they can see.",
      (
        [
          ["own, client audience", { audience: "client", own: true }],
          ["someone else's, client audience", { audience: "client", own: false }],
          ["someone else's, internal", { audience: "internal", own: false }],
          ["own, deleted", { audience: "client", own: true, deleted: true }],
          ["own, read_only", { audience: "client", own: true, workspace: "read_only" }],
        ] as const
      ).map(([label, c]) => ({
        label,
        ref: { kind: "comment", id: "c-x" } as const,
        action: "resolve" as const,
        edit: (actor: Actor) => (w: World) => {
          if ("workspace" in c) w.workspace.status = c.workspace;
          w.comments = [
            {
              id: "c-x",
              versionId: "v-1",
              audience: c.audience,
              authorUserId: c.own ? (userIdOf(actor) ?? SOMEONE) : SOMEONE,
              guestIdentityId: null,
              deleted: "deleted" in c,
            },
          ];
        },
      })),
    ),
    stateTable(
      "Comment on a task (P2-A)",
      "The team only, and always internal. `comment_internal` is asked on the task, the rest on the comment.",
      (
        [
          ["write one", "comment_internal", {}],
          ["write one, with only the task", "comment_internal", { access: "task" }],
          ["write one, no way to the task", "comment_internal", { access: "none" }],
          ["write one, read_only", "comment_internal", { workspace: "read_only" }],
          ["read", "view", {}],
          ["reply", "comment", {}],
          ["reply, deleted", "comment", { deleted: true }],
          ["resolve", "resolve", {}],
          ["change its audience", "change_audience", {}],
        ] as const
      ).map(([label, action, s]) => ({
        label,
        ref: action === "comment_internal" ? ({ kind: "task", id: "t-1" } as const) : ({ kind: "comment", id: "c-x" } as const),
        action,
        edit: taskCommentWorld(s),
      })),
    ),
    stateTable("payout_reject", "Owner only, while pending.", [
      { label: "pending", ref: PAYOUT, action: "payout_reject", edit: payoutWith("pending") },
      { label: "approved", ref: PAYOUT, action: "payout_reject", edit: payoutWith("approved") },
      { label: "pending, read_only", ref: PAYOUT, action: "payout_reject", edit: payoutWith("pending", { workspace: "read_only" }) },
    ]),
    table(
      "Version: not client-visible (Invariant 13)",
      "Another version of the deliverable is client-visible; this one is not.",
      ["view", "download", "comment"],
      { kind: "version", id: "v-1" },
      internalVersion,
    ),
    stateTable("Upload to a deliverable", "D7: a delivered deliverable refuses uploads until reopened.", [
      { label: "open", ref: DELIVERABLE, action: "upload", edit: deliverableWith({}) },
      { label: "delivered", ref: DELIVERABLE, action: "upload", edit: deliverableWith({ status: "approved", delivered: true }) },
      { label: "archived", ref: DELIVERABLE, action: "upload", edit: deliverableWith({ isArchived: true }) },
      { label: "delivered, read_only", ref: DELIVERABLE, action: "upload", edit: deliverableWith({ delivered: true }, "read_only") },
    ]),
    ...(
      [
        ["Canvas: in an assigned project", "assigned"],
        ["Canvas: only a task in its project", "task"],
      ] as const
    ).map(([title, access]) => table(`${title} (CANVAS-MODE-PLAN §5)`, "What each role may do with the live board.", Object.keys(CANVAS_RULES) as (keyof typeof CANVAS_RULES)[], CANVAS, canvasWorld(access))),
    table("Canvas publication: current (CANVAS-MODE-PLAN §5)", "The one the canvas shows now.", CANVAS_PUBLICATION_ACTIONS, PUBLICATION, canvasWorld("assigned")),
    table("Canvas publication: replaced or withdrawn (CANVAS-MODE-PLAN §5)", "The team's history; nobody outside opens it.", CANVAS_PUBLICATION_ACTIONS, PUBLICATION, canvasWorld("assigned", "active", DEFAULT_LINK, false)),
    ...actionTables(),
    ...(["workspace", "project", "client", "dm"] as const).flatMap((kind) =>
      (kind === "dm" ? [true, false] : [false]).map((isMember) =>
        table(
          `Chat: ${kind} channel${kind === "dm" ? (isMember ? ", a member" : ", not a member") : ""} (CONVERSATIONS-PLAN §3B)`,
          "Channel actions. `create_channel` is `manage_channels` and `create_dm` is `send_message`, in the workspace table.",
          ["view", "post", "manage_channel", "archive"],
          { kind: "channel", id: "ch-1" },
          () => (w) => {
            Object.assign(w.channels[0]!, { kind, isMember, projectId: kind === "project" || kind === "client" ? "p-1" : null, clientId: kind === "client" ? "c-1" : null });
          },
        ),
      ),
    ),
    ...(["project", "client", "dm"] as const).map((kind) =>
      table(
        `Chat: another person's message in a ${kind} channel`,
        "The actor is a member of the direct message and did not write the message.",
        ["view", "edit_message", "delete_message", "react", "pin_message"],
        { kind: "message", id: "msg-1" },
        () => (w) => {
          Object.assign(w.channels[0]!, { kind, isMember: true, projectId: kind === "dm" ? null : "p-1", clientId: kind === "client" ? "c-1" : null });
          w.messages[0]!.authorUserId = "u-someone-else";
        },
      ),
    ),
    table(
      "Version: read-only workspace",
      "As the first table, with the workspace in `read_only` (§5.7).",
      VERSION_ACTIONS,
      { kind: "version", id: "v-1" },
      scenario({ workspace: "read_only" }),
    ),
  ].join("\n");
  await expect(md).toMatchFileSnapshot("./permission-matrix.md");
});

