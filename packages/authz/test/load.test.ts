/** The loaders against a real database: same decisions as the rule fixtures. */
import {
  comments,
  createRepository,
  deliverables,
  editorLedgerEntries,
  eq,
  projectMemberAssignments,
  shareLinks,
  versions,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import type { TestDatabase } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RESOURCE_ACTIONS, type ResourceRef } from "../src/actions.js";
import type { Actor } from "../src/actor.js";
import { authorize } from "../src/authorize.js";
import { loadActor, loadGuestActor, loadPolicyContext, type PolicyRefs } from "../src/load/index.js";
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
  requestIds: [UUID.request],
  shareLinkIds: ["l-1"],
  commentIds: ["c-internal", "c-client"],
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
  ];

  it.each(profiles)("%s, every resource × action", async (_name, load) => {
    const actor = await load();
    const loaded = await loadPolicyContext(repo, actor, EVERYTHING);
    // The guest row has a generated id; everything else is the fixture actor.
    const expected = ctxFor(actor, (w) => {
      const seeded = seededWorld();
      w.requests = seeded.requests;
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
    });
    expect(ctx.projects.size + ctx.deliverables.size + ctx.versions.size).toBe(0);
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
        id: "c-task", versionId: null, taskId: "t-1", audience: "internal", authorUserId: IDS.pm, guestIdentityId: null, deleted: false,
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
