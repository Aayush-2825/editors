/** The loaders against a real database: same decisions as the rule fixtures. */
import { randomUUID } from "node:crypto";
import {
  and,
  clientProjectAccess,
  clients,
  comments,
  createRepository,
  deliverables,
  editorLedgerEntries,
  eq,
  projectMemberAssignments,
  projects,
  reviewRequests,
  scriptMembers,
  scripts,
  scriptVersions,
  shareLinks,
  storyboards,
  storyboardVersions,
  versions,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import type { TestDatabase } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RESOURCE_ACTIONS, type ResourceRef } from "../src/actions.js";
import type { Actor } from "../src/actor.js";
import { authorize } from "../src/authorize.js";
import { loadActor, loadGuestActor, clientStoryboardVersionCondition, loadPolicyContext, scriptViewCondition, storyboardViewCondition, visibleStoryboardRequestCondition, visibleScriptRequestCondition, type PolicyRefs } from "../src/load/index.js";
import { IDS, WS, ctxFor } from "../src/testing/fixtures.js";
import { seedDatabase, seededWorld, UUID } from "./db/seed.js";

let database: TestDatabase;
let repo: ScopedRepository;
let seed: ScopedRepository;

beforeAll(async () => {
  database = await seedDatabase("authz_load");
  repo = createRepository(database.runtime.db).scoped({ workspaceId: WS });
  seed = createRepository(database.migrator.db).systemScope(WS, "test changes");
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

const EVERYTHING: PolicyRefs = {
  projectIds: ["p-1", "p-2"],
  taskIds: ["t-1", "t-2"],
  deliverableIds: ["d-1", "d-2", "d-3"],
  versionIds: ["v-1", "v-2", "v-3"],
  requestIds: [UUID.request, UUID.scriptRequest, UUID.boardRequest],
  storyboardIds: [UUID.board],
  storyboardVersionIds: [UUID.boardVersion],
  shareLinkIds: ["l-1", "l-s"],
  commentIds: ["c-internal", "c-client", "cs-draft", "cs-client"],
  scriptIds: ["s-1", "s-2"],
  scriptVersionIds: ["sv-1", "sv-0"],
  payoutRequestIds: ["po-1"],
  memberIds: [`m-${IDS.editor}`],
};

const RESOURCES: ResourceRef[] = (
  [
    ["project", EVERYTHING.projectIds],
    ["task", EVERYTHING.taskIds],
    ["deliverable", EVERYTHING.deliverableIds],
    ["version", EVERYTHING.versionIds],
    ["review_request", EVERYTHING.requestIds],
    ["share_link", EVERYTHING.shareLinkIds],
    ["comment", EVERYTHING.commentIds],
    ["payout_request", EVERYTHING.payoutRequestIds],
    ["member", EVERYTHING.memberIds],
    ["script", EVERYTHING.scriptIds],
    ["script_version", EVERYTHING.scriptVersionIds],
    ["storyboard", EVERYTHING.storyboardIds],
    ["storyboard_version", EVERYTHING.storyboardVersionIds],
    ["workspace", [WS]],
  ] as const
).flatMap(([kind, ids]) => ids!.map((id) => ({ kind, id })));

async function actorOf(userId: string): Promise<Actor> {
  const actor = await loadActor(repo, { userId });
  if (!actor) throw new Error(`no actor for ${userId}`);
  return actor;
}

async function guestActor() {
  const actor = await loadGuestActor(repo, { sessionId: UUID.guestSession, shareLinkId: "l-1" });
  if (!actor) throw new Error("no guest");
  return actor;
}

async function scriptGuest() {
  const actor = await loadGuestActor(repo, { sessionId: UUID.scriptGuestSession, shareLinkId: "l-s" });
  if (!actor) throw new Error("no guest");
  return actor;
}

const decide = async (actor: Actor, ref: ResourceRef, refs: PolicyRefs, action = "view" as const) =>
  authorize(await loadPolicyContext(repo, actor, refs), ref, action);

describe("loaded contexts decide like the rule fixtures", () => {
  const profiles: [string, () => Promise<Actor>][] = [
    ["owner", () => actorOf(IDS.owner)],
    ["pm", () => actorOf(IDS.pm)],
    ["editor", () => actorOf(IDS.editor)],
    ["task-scoped editor", () => actorOf(IDS.otherEditor)],
    ["scriptwriter", () => actorOf(IDS.scriptwriter)],
    ["client", () => actorOf(IDS.client)],
    ["guest", guestActor],
    ["guest of a script", scriptGuest],
  ];

  it.each(profiles)("%s, every resource × action", async (_name, load) => {
    const actor = await load();
    const loaded = await loadPolicyContext(repo, actor, EVERYTHING);
    // The guest row has a generated id; everything else is the fixture actor.
    const expected = ctxFor(actor, (w) => {
      const seeded = seededWorld();
      w.requests = seeded.requests;
      w.storyboards = seeded.storyboards;
      w.storyboardVersions = seeded.storyboardVersions;
      w.members = seeded.members;
    });
    const mismatches: string[] = [];
    for (const ref of RESOURCES) {
      for (const action of RESOURCE_ACTIONS[ref.kind]) {
        const got = JSON.stringify(authorize(loaded, ref, action));
        const want = JSON.stringify(authorize(expected, ref, action));
        if (got !== want) mismatches.push(`${ref.kind}:${ref.id} ${action}: expected ${want}, got ${got}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("loads the same rows from a single ref as from all of them", async () => {
    const actor = await actorOf(IDS.editor);
    for (const [refs, ref] of [
      [{ commentIds: ["c-client"] }, { kind: "comment", id: "c-client" }],
      [{ requestIds: [UUID.request] }, { kind: "review_request", id: UUID.request }],
      [{ versionIds: ["v-1"] }, { kind: "version", id: "v-1" }],
      [{ taskIds: ["t-1"] }, { kind: "task", id: "t-1" }],
      [{ shareLinkIds: ["l-1"] }, { kind: "share_link", id: "l-1" }],
      [{ payoutRequestIds: ["po-1"] }, { kind: "payout_request", id: "po-1" }],
      [{ scriptIds: ["s-1"] }, { kind: "script", id: "s-1" }],
      [{ scriptVersionIds: ["sv-1"] }, { kind: "script_version", id: "sv-1" }],
      // A ref that turns out to be about a script brings the script with it.
      [{ requestIds: [UUID.scriptRequest] }, { kind: "review_request", id: UUID.scriptRequest }],
      [{ commentIds: ["cs-client"] }, { kind: "comment", id: "cs-client" }],
      [{ commentIds: ["cs-draft"] }, { kind: "comment", id: "cs-draft" }],
      [{ shareLinkIds: ["l-s"] }, { kind: "share_link", id: "l-s" }],
      [{ storyboardIds: [UUID.board] }, { kind: "storyboard", id: UUID.board }],
      [{ storyboardVersionIds: [UUID.boardVersion] }, { kind: "storyboard_version", id: UUID.boardVersion }],
      [{ requestIds: [UUID.boardRequest] }, { kind: "review_request", id: UUID.boardRequest }],
    ] as const) {
      expect(await decide(actor, ref, refs), ref.kind).toEqual({ allow: true });
    }
  });

  it("keeps the current version of an approved deliverable (delete_version)", async () => {
    const actor = await actorOf(IDS.pm);
    const remove = async () =>
      authorize(await loadPolicyContext(repo, actor, { versionIds: ["v-3"] }), { kind: "version", id: "v-3" }, "delete_version");
    expect(await remove()).toEqual({ allow: true });
    await seed.update(deliverables).set({ currentVersionId: "v-3", status: "approved" }).where(eq(deliverables.id, "d-3"));
    try {
      expect(await remove()).toMatchObject({ reason: "state" });
    } finally {
      await seed.update(deliverables).set({ currentVersionId: null, status: "draft" }).where(eq(deliverables.id, "d-3"));
    }
  });

  it("finds no member of another workspace", async () => {
    const ctx = await loadPolicyContext(repo, await actorOf(IDS.owner), { memberIds: ["m-rival"] });
    expect([...ctx.members.keys()]).toEqual([]);
    expect(authorize(ctx, { kind: "member", id: "m-rival" }, "remove_member")).toMatchObject({ status: 404 });
  });

  it("loads every comment of a version by the version's id", async () => {
    const ctx = await loadPolicyContext(repo, await actorOf(IDS.pm), { commentVersionIds: ["v-1"] });
    expect([...ctx.comments.keys()].sort()).toEqual(["c-client", "c-internal"]);
    expect([...ctx.versions.keys()]).toEqual(["v-1"]);
  });
});

describe("actors", () => {
  it("carries the role, client and permission epoch", async () => {
    expect(await actorOf(IDS.pm)).toEqual({
      kind: "member",
      userId: IDS.pm,
      workspaceId: WS,
      role: "project_manager",
      epoch: 0,
    });
    expect(await actorOf(IDS.client)).toMatchObject({ kind: "client", clientId: "c-1", epoch: 0 });
  });

  it("gives outsiders nothing, and platform admins no tenant rows (D17)", async () => {
    expect(await loadActor(repo, { userId: "u-rival" })).toBeNull();
    const admin = await loadActor(repo, { userId: "u-admin", isPlatformAdmin: true });
    expect(admin).toEqual({ kind: "platform_admin", userId: "u-admin" });
    const ctx = await loadPolicyContext(repo, admin!, EVERYTHING);
    expect(ctx.projects.size + ctx.versions.size + ctx.comments.size).toBe(0);
    // A platform admin who is a member is that member.
    expect(await loadActor(repo, { userId: IDS.pm, isPlatformAdmin: true })).toMatchObject({ kind: "member" });
  });

  it("loads guest identities on their own link only", async () => {
    expect(await guestActor()).toMatchObject({ email: IDS.guestEmail, emailVerified: true });
    expect(await loadGuestActor(repo, { sessionId: UUID.guestSession, shareLinkId: "l-other" })).toBeNull();
  });

  it("refuses a repository of another workspace", async () => {
    const other = createRepository(database.runtime.db).scoped({ workspaceId: "ws-2" });
    await expect(loadPolicyContext(other, await actorOf(IDS.pm), EVERYTHING)).rejects.toThrow(/another workspace/);
  });

  it("never loads another workspace's rows", async () => {
    const ctx = await loadPolicyContext(repo, await actorOf(IDS.owner), {
      projectIds: ["p-rival"],
      deliverableIds: ["d-rival"],
      versionIds: ["v-rival"],
      scriptIds: ["s-rival"],
      scriptVersionIds: ["sv-rival"],
    });
    expect(ctx.projects.size + ctx.deliverables.size + ctx.versions.size + ctx.scripts.size + ctx.scriptVersions.size).toBe(0);
  });
});

describe("scripts (SCRIPTS-V2 §3)", () => {
  const sv1 = { kind: "script_version", id: "sv-1" } as const;
  const s1 = { kind: "script", id: "s-1" } as const;

  it("a review of a script loads its request, the script and the project, and no video", async () => {
    const ctx = await loadPolicyContext(repo, await actorOf(IDS.pm), { requestIds: [UUID.scriptRequest] });
    expect([...ctx.scripts.keys()]).toEqual(["s-1"]);
    expect([...ctx.scriptVersions.keys()]).toEqual(["sv-1"]);
    expect([...ctx.projects.keys()]).toEqual(["p-1"]);
    expect(ctx.versions.size + ctx.deliverables.size).toBe(0);
    expect(ctx.openRequestByVersion.get("sv-1")?.id).toBe(UUID.scriptRequest);
    expect(authorize(ctx, sv1, "approve")).toEqual({ allow: true });
  });

  it("a closed request finds the open one of the same version, as for a video", async () => {
    const closed = "00000000-0000-4000-8000-0000000000c1";
    await seed.insert(reviewRequests).values({
      id: closed, projectId: "p-1", subjectKind: "script_version", scriptId: "s-1", scriptVersionId: "sv-1",
      stage: "internal", status: "cancelled", statusBefore: "draft", requestedBy: IDS.pm,
    });
    try {
      const ctx = await loadPolicyContext(repo, await actorOf(IDS.pm), { requestIds: [closed] });
      expect(ctx.reviewRequests.get(closed)).toMatchObject({ status: "cancelled", versionId: null, scriptVersionId: "sv-1" });
      expect(ctx.openRequestByVersion.get("sv-1")?.id).toBe(UUID.scriptRequest);
    } finally {
      await seed.delete(reviewRequests).where(eq(reviewRequests.id, closed));
    }
  });

  it("only what publishing wrote counts as published", async () => {
    const published = async (change: object) => {
      await seed.update(scriptVersions).set(change).where(eq(scriptVersions.id, "sv-0"));
      return (await loadPolicyContext(repo, await actorOf(IDS.pm), { scriptVersionIds: ["sv-0"] })).scriptVersions.get("sv-0")!.published;
    };
    expect(await published({ reason: "restore", content: [] })).toBe(false);
    expect(await published({ reason: "auto" })).toBe(false);
    // Made before 0027: a manual version without content.
    expect(await published({ reason: "manual", content: null })).toBe(false);
    expect(await published({ reason: "manual", content: [] })).toBe(true);
    expect(await published({ reason: "restore" })).toBe(false);
  });

  it("a deleted script, or the script of a deleted project, is gone with all that hangs on it", async () => {
    const pm = await actorOf(IDS.pm);
    const refs = { scriptIds: ["s-1"], scriptVersionIds: ["sv-1"], commentIds: ["cs-client"], requestIds: [UUID.scriptRequest], shareLinkIds: ["l-s"] };
    const seen = async () => {
      const ctx = await loadPolicyContext(repo, pm, refs);
      return [s1, sv1, { kind: "comment", id: "cs-client" }, { kind: "review_request", id: UUID.scriptRequest }, { kind: "share_link", id: "l-s" }]
        .map((ref) => authorize(ctx, ref as ResourceRef, "view").allow);
    };
    expect(await seen()).toEqual([true, true, true, true, true]);
    const gone = { deletedAt: new Date(), purgeAfter: new Date() };
    await seed.update(scripts).set({ deletedAt: new Date() }).where(eq(scripts.id, "s-1"));
    expect(await seen()).toEqual([false, false, false, false, false]);
    expect(await decide(await scriptGuest(), sv1, { scriptVersionIds: ["sv-1"] })).toMatchObject({ status: 404 });
    await seed.update(scripts).set({ deletedAt: null }).where(eq(scripts.id, "s-1"));
    await seed.update(projects).set(gone).where(eq(projects.id, "p-1"));
    expect(await seen()).toEqual([false, false, false, false, false]);
    expect(await decide(await scriptGuest(), sv1, { scriptVersionIds: ["sv-1"] })).toMatchObject({ status: 404 });
    await seed.update(projects).set({ deletedAt: null, purgeAfter: null }).where(eq(projects.id, "p-1"));
    expect(await seen()).toEqual([true, true, true, true, true]);
  });

  it("a revoked link of a script gives its guest nothing", async () => {
    const guest = await scriptGuest();
    expect(await decide(guest, sv1, { scriptVersionIds: ["sv-1"] })).toEqual({ allow: true });
    await seed.update(shareLinks).set({ status: "revoked" }).where(eq(shareLinks.id, "l-s"));
    expect(await decide(guest, sv1, { scriptVersionIds: ["sv-1"] })).toMatchObject({ reason: "not_found" });
    await seed.update(shareLinks).set({ status: "active" }).where(eq(shareLinks.id, "l-s"));
  });

  it("being taken off a restricted script closes it", async () => {
    const tom = await actorOf(IDS.otherEditor);
    const s2 = { kind: "script", id: "s-2" } as const;
    expect(await decide(tom, s2, { scriptIds: ["s-2"] })).toEqual({ allow: true });
    await seed.delete(scriptMembers).where(eq(scriptMembers.userId, IDS.otherEditor));
    expect(await decide(tom, s2, { scriptIds: ["s-2"] })).toMatchObject({ reason: "not_found" });
    await seed.insert(scriptMembers).values({ scriptId: "s-2", userId: IDS.otherEditor });
  });
});

describe("a list of scripts holds exactly what `view` allows (`scriptViewCondition`)", () => {
  // Every visibility × project × creator, once without names on it and once shared with everyone here.
  const VISIBILITIES = ["workspace", "project", "restricted"] as const;
  const STATES = ["live", "archived", "deleted"] as const;
  const staff = [IDS.owner, IDS.pm, IDS.editor, IDS.otherEditor, IDS.scriptwriter];
  const ids: string[] = [];

  beforeAll(async () => {
    await seed.insert(projects).values({ id: "p-gone", name: "Gone", deletedAt: new Date(), purgeAfter: new Date() });
    for (const visibility of VISIBILITIES)
      for (const projectId of [null, "p-1", "p-2", "p-gone"])
        for (const createdByUserId of [null, IDS.pm, IDS.editor, IDS.scriptwriter])
          for (const shared of [false, true])
            for (const state of STATES) {
              const id = `o-${visibility}-${projectId}-${createdByUserId}-${shared}-${state}`;
              ids.push(id);
              await seed.insert(scripts).values({
                id, title: id, visibility, projectId, createdByUserId,
                archivedAt: state === "archived" ? new Date() : null,
                deletedAt: state === "deleted" ? new Date() : null,
              });
              if (shared) await seed.insert(scriptMembers).values([IDS.otherEditor, IDS.scriptwriter].map((userId) => ({ scriptId: id, userId })));
            }
  }, 60_000);

  const listed = async (actor: Actor) => {
    const ctx = await loadPolicyContext(repo, actor);
    const rows = await repo.select({ id: scripts.id }).from(scripts).where(scriptViewCondition(ctx));
    return rows.map((row) => row.id).filter((id) => ids.includes(id)).sort();
  };
  const viewable = async (actor: Actor) => {
    const ctx = await loadPolicyContext(repo, actor, { scriptIds: ids });
    return ids.filter((id) => authorize(ctx, { kind: "script", id }, "view").allow).sort();
  };

  it("for every role", async () => {
    const sizes: Record<string, number> = {};
    for (const userId of staff) {
      const actor = await actorOf(userId);
      const list = await listed(actor);
      expect(list, userId).toEqual(await viewable(actor));
      sizes[userId] = list.length;
    }
    // Managers: all but the deleted ones and the deleted project's (3 × 3 × 4 × 2 × 2). The others see less, and not the same.
    expect(sizes).toMatchObject({ [IDS.owner]: 144, [IDS.pm]: 144 });
    expect(new Set([sizes[IDS.editor], sizes[IDS.otherEditor], sizes[IDS.scriptwriter], 144]).size).toBe(4);
  });

  it("is empty for a client and a guest", async () => {
    for (const actor of [await actorOf(IDS.client), await guestActor(), await scriptGuest()]) {
      expect(await listed(actor)).toEqual([]);
      expect(await viewable(actor)).toEqual([]);
    }
  });

  it("is empty for someone who left while their actor was still held", async () => {
    await seed.insert(workspaceMembers).values({ id: "m-left", userId: "u-rival", role: "editor" });
    const stale = await actorOf("u-rival");
    const own = `o-restricted-null-${IDS.editor}-false-live`;
    await seed.update(scripts).set({ createdByUserId: "u-rival" }).where(eq(scripts.id, own));
    try {
      expect(await listed(stale)).toEqual(expect.arrayContaining([own, "o-workspace-null-null-false-live"]));
      await seed.delete(workspaceMembers).where(eq(workspaceMembers.id, "m-left"));

      const ctx = await loadPolicyContext(repo, stale, { scriptIds: ids });
      expect(ids.filter((id) => authorize(ctx, { kind: "script", id }, "view").allow)).toEqual([]);
      expect(await repo.select({ id: scripts.id }).from(scripts).where(scriptViewCondition(ctx))).toEqual([]);
    } finally {
      await seed.update(scripts).set({ createdByUserId: IDS.editor }).where(eq(scripts.id, own));
    }
  });

  it("names nobody of another workspace: a share there opens nothing here", async () => {
    const rival = createRepository(database.migrator.db).systemScope("ws-2", "test changes");
    await rival.insert(workspaceMembers).values({ id: "m-tom-2", userId: IDS.otherEditor, role: "editor" });
    await rival.insert(scriptMembers).values({ scriptId: "s-rival", userId: IDS.otherEditor });
    const tom = await actorOf(IDS.otherEditor);
    const ctx = await loadPolicyContext(repo, tom, { scriptIds: ["s-rival"] });
    expect(ctx.scripts.size).toBe(0);
    const rows = await repo.select({ id: scripts.id }).from(scripts).where(scriptViewCondition(ctx));
    expect(rows.map((row) => row.id)).not.toContain("s-rival");
  });
});

describe("a list of script reviews holds exactly what `view` allows (`visibleScriptRequestCondition`)", () => {
  const requestIds: string[] = [];

  beforeAll(async () => {
    // Granted to the client, and then: none of theirs, another client's, or deleted. And one of theirs, not granted.
    await seed.insert(clients).values({ id: "c-other", name: "Other", contactEmail: "other@example.test" });
    await seed.insert(projects).values([
      { id: "r-none", name: "No client" },
      { id: "r-ungranted", name: "Theirs, unseen", clientId: "c-1" },
      { id: "r-other", name: "Another client's", clientId: "c-other" },
      { id: "r-gone", name: "Gone", clientId: "c-1", deletedAt: new Date(), purgeAfter: new Date() },
    ]);
    await seed
      .insert(clientProjectAccess)
      .values(["r-none", "r-other", "r-gone"].map((projectId) => ({ id: `g-${projectId}`, clientId: "c-1", memberId: `m-${IDS.client}`, projectId })));
    for (const projectId of ["p-1", "p-2", "r-none", "r-ungranted", "r-other", "r-gone"])
      for (const visibility of ["workspace", "restricted"] as const)
        for (const state of ["live", "archived", "deleted"] as const) {
          const scriptId = `q-${projectId}-${visibility}-${state}`;
          await seed.insert(scripts).values({
            id: scriptId, title: scriptId, projectId, visibility, createdByUserId: IDS.pm,
            archivedAt: state === "archived" ? new Date() : null,
            deletedAt: state === "deleted" ? new Date() : null,
          });
          let versionNumber = 0;
          for (const stage of ["internal", "client"] as const)
            for (const isClientVisible of [false, true])
              for (const reason of ["manual", "restore"] as const) {
                const [versionId, id] = [randomUUID(), randomUUID()];
                await seed.insert(scriptVersions).values({ id: versionId, scriptId, versionNumber: ++versionNumber, title: "S", label: "Draft", content: [], reason, isClientVisible });
                await seed.insert(reviewRequests).values({
                  id, projectId, subjectKind: "script_version", scriptId, scriptVersionId: versionId, stage, statusBefore: "draft", requestedBy: IDS.pm,
                });
                requestIds.push(id);
              }
        }
  }, 60_000);

  /** As the Inbox asks: every request, with whatever it is about beside it. */
  const listed = async (actor: Actor) => {
    const rows = await repo
      .select({ id: reviewRequests.id, videoId: reviewRequests.versionId })
      .from(reviewRequests)
      .leftJoin(scriptVersions, eq(scriptVersions.id, reviewRequests.scriptVersionId))
      .leftJoin(scripts, eq(scripts.id, scriptVersions.scriptId))
      .where(and(visibleScriptRequestCondition(await loadPolicyContext(repo, actor))));
    expect(rows.filter((row) => row.videoId !== null)).toEqual([]);
    return rows.map((row) => row.id).filter((id) => requestIds.includes(id)).sort();
  };

  it("for every role", async () => {
    const sizes: Record<string, number> = {};
    for (const userId of [IDS.owner, IDS.pm, IDS.editor, IDS.otherEditor, IDS.scriptwriter, IDS.client]) {
      const actor = await actorOf(userId);
      const ctx = await loadPolicyContext(repo, actor, { requestIds });
      const list = await listed(actor);
      expect(list, userId).toEqual(requestIds.filter((id) => authorize(ctx, { kind: "review_request", id }, "view").allow).sort());
      sizes[userId] = list.length;
    }
    // Managers: five live projects × 2 × 2 × 8. The client: two open projects × both visibilities × one of the eight.
    expect(sizes).toMatchObject({ [IDS.owner]: 160, [IDS.pm]: 160, [IDS.client]: 4 });
    expect(sizes[IDS.editor]).toBeGreaterThan(0);
  });
});

describe("the board list filters agree with authorize", () => {
  const profiles = [IDS.owner, IDS.pm, IDS.editor, IDS.otherEditor, IDS.scriptwriter, IDS.client];
  const found = async (condition: ReturnType<typeof storyboardViewCondition>) =>
    (await repo.select({ id: storyboards.id }).from(storyboards).innerJoin(storyboardVersions, eq(storyboardVersions.storyboardId, storyboards.id)).where(condition)).length;

  it.each(profiles)("%s", async (userId) => {
    const actor = await actorOf(userId);
    const ctx = await loadPolicyContext(repo, actor, { storyboardIds: [UUID.board], storyboardVersionIds: [UUID.boardVersion], requestIds: [UUID.boardRequest] });
    const sees = (kind: "storyboard" | "storyboard_version", id: string) => (authorize(ctx, { kind, id }, "view").allow ? 1 : 0);
    if (actor.kind === "client") {
      expect(await found(storyboardViewCondition(ctx))).toBe(0);
      expect(await found(clientStoryboardVersionCondition(ctx))).toBe(sees("storyboard_version", UUID.boardVersion));
    } else {
      expect(await found(storyboardViewCondition(ctx))).toBe(sees("storyboard", UUID.board));
    }
    const requests = await repo
      .select({ id: reviewRequests.id })
      .from(reviewRequests)
      .innerJoin(storyboardVersions, eq(storyboardVersions.id, reviewRequests.storyboardVersionId))
      .innerJoin(storyboards, eq(storyboards.id, storyboardVersions.storyboardId))
      .where(visibleStoryboardRequestCondition(ctx));
    const sawRequest = authorize(ctx, { kind: "review_request", id: UUID.boardRequest }, "view").allow;
    expect(requests.length).toBe(sawRequest ? 1 : 0);
  });

  it("drops a deleted board, and a hidden or archived one for a client", async () => {
    const reader = async () => {
      const [staff, client] = [await actorOf(IDS.pm), await actorOf(IDS.client)];
      const refs = { storyboardVersionIds: [UUID.boardVersion] };
      return [
        await found(storyboardViewCondition(await loadPolicyContext(repo, staff, refs))),
        await found(clientStoryboardVersionCondition(await loadPolicyContext(repo, client, refs))),
      ];
    };
    const board = (set: Partial<typeof storyboards.$inferInsert>) => seed.update(storyboards).set(set).where(eq(storyboards.id, UUID.board));
    const version = (isClientVisible: boolean) => seed.update(storyboardVersions).set({ isClientVisible }).where(eq(storyboardVersions.id, UUID.boardVersion));
    expect(await reader()).toEqual([1, 1]);
    await version(false);
    expect(await reader()).toEqual([1, 0]);
    await version(true);
    await board({ archivedAt: new Date() });
    expect(await reader()).toEqual([1, 0]);
    await board({ archivedAt: null, deletedAt: new Date() });
    expect(await reader()).toEqual([0, 0]);
    await board({ deletedAt: null });
  });
});

describe("changes are picked up", () => {
  it("expired and revoked links give a guest nothing", async () => {
    const version = { kind: "version", id: "v-1" } as const;
    const guest = await guestActor();
    for (const change of [{ expiresAt: new Date(Date.now() - 1000) }, { status: "revoked" as const }]) {
      await seed.update(shareLinks).set(change).where(eq(shareLinks.id, "l-1"));
      expect(await decide(guest, version, { versionIds: ["v-1"] })).toMatchObject({ reason: "not_found" });
      await seed.update(shareLinks).set({ expiresAt: null, status: "active" }).where(eq(shareLinks.id, "l-1"));
    }
  });

  it("folder and project links reach the deliverables in their scope", async () => {
    const guest = await guestActor();
    const view = () => decide(guest, { kind: "version", id: "v-1" }, { versionIds: ["v-1"] });
    await seed.update(shareLinks).set({ scopeType: "project", deliverableId: null }).where(eq(shareLinks.id, "l-1"));
    expect(await view()).toEqual({ allow: true });
    await seed.update(shareLinks).set({ scopeType: "folder", folderName: "Reels" }).where(eq(shareLinks.id, "l-1"));
    expect(await view()).toMatchObject({ reason: "visibility" });
    await seed.update(deliverables).set({ folderName: "Reels" }).where(eq(deliverables.id, "d-1"));
    expect(await view()).toEqual({ allow: true });
    await seed.update(deliverables).set({ folderName: null }).where(eq(deliverables.id, "d-1"));
    await seed
      .update(shareLinks)
      .set({ scopeType: "deliverable", deliverableId: "d-1", folderName: null })
      .where(eq(shareLinks.id, "l-1"));
  });

  it("a comment on a task loads the task and its project, and no version", async () => {
    await seed.insert(comments).values({ id: "c-task", taskId: "t-1", audience: "internal", authorUserId: IDS.pm, body: {}, plainText: "Team only" });
    try {
      const ref = { kind: "comment", id: "c-task" } as const;
      const ctx = await loadPolicyContext(repo, await actorOf(IDS.pm), { commentIds: ["c-task", "c-client"] });
      expect(ctx.comments.get("c-task")).toEqual({
        id: "c-task", versionId: null, taskId: "t-1", scriptId: null, storyboardId: null, storyboardVersionId: null, scriptVersionId: null, audience: "internal", clientId: null, authorUserId: IDS.pm, guestIdentityId: null, deleted: false, canvasProjectId: null, canvasPublicationId: null,
      });
      expect(ctx.comments.get("c-client")).toMatchObject({ versionId: "v-1", taskId: null });
      expect([...ctx.versions.keys()]).toEqual(["v-1"]);
      const refs = { commentIds: ["c-task"] };
      for (const userId of [IDS.owner, IDS.pm, IDS.editor]) expect(await decide(await actorOf(userId), ref, refs), userId).toEqual({ allow: true });
      expect(await decide(await actorOf(IDS.client), ref, refs)).toMatchObject({ status: 404 });
      expect(await decide(await guestActor(), ref, refs)).toMatchObject({ status: 404 });
    } finally {
      await seed.delete(comments).where(eq(comments.id, "c-task"));
    }
  });

  it("soft-deleted rows are missing; a deleted comment is a tombstone", async () => {
    const actor = await actorOf(IDS.pm);
    await seed.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, "c-client"));
    const ctx = await loadPolicyContext(repo, actor, { commentIds: ["c-client"] });
    expect(ctx.comments.get("c-client")).toMatchObject({ deleted: true });
    await seed.update(comments).set({ deletedAt: null }).where(eq(comments.id, "c-client"));

    await seed.update(versions).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(versions.id, "v-1"));
    expect(await decide(actor, { kind: "comment", id: "c-client" }, { commentIds: ["c-client"] })).toMatchObject({
      reason: "not_found",
    });
    await seed.update(versions).set({ deletedAt: null, purgeAfter: null }).where(eq(versions.id, "v-1"));
  });

  it("deletes only a deliverable with no review request or ledger row", async () => {
    const actor = await actorOf(IDS.pm);
    const remove = async (id: string) =>
      authorize(
        await loadPolicyContext(repo, actor, { deliverableIds: [id] }),
        { kind: "deliverable", id },
        "delete_deliverable",
      );

    expect(await remove("d-1")).toMatchObject({ reason: "state", status: 403 }); // r-1
    expect(await remove("d-3")).toEqual({ allow: true });

    await seed.insert(editorLedgerEntries).values({
      id: "le-1",
      editorUserId: IDS.otherEditor,
      deliverableId: "d-3",
      entryType: "adjustment",
      amountCents: 100,
      note: "test",
    });
    expect(await remove("d-3")).toMatchObject({ reason: "state", code: "LEDGER_ENTRIES_EXIST" });
  });

  it("reloads a stale actor: lost assignments and removed members (§5.8)", async () => {
    const version = { kind: "version", id: "v-1" } as const;
    const stale = await actorOf(IDS.scriptwriter);
    expect(await decide(stale, version, { versionIds: ["v-1"] })).toEqual({ allow: true });

    await seed.delete(projectMemberAssignments).where(eq(projectMemberAssignments.memberId, `m-${IDS.scriptwriter}`));
    await seed.update(workspaceMembers).set({ permissionEpoch: 1 }).where(eq(workspaceMembers.userId, IDS.scriptwriter));
    const ctx = await loadPolicyContext(repo, stale, { versionIds: ["v-1"] });
    expect(ctx.actor).toMatchObject({ epoch: 1 });
    expect(authorize(ctx, version, "view")).toMatchObject({ reason: "not_member" });

    await seed.delete(workspaceMembers).where(eq(workspaceMembers.userId, IDS.scriptwriter));
    const gone = await loadPolicyContext(repo, ctx.actor, { versionIds: ["v-1"] });
    expect(authorize(gone, version, "view")).toMatchObject({ status: 404 });
  });
});
