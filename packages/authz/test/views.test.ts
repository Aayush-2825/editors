/** Projections over real rows: what each audience gets, and what never leaks (§5.9). */
import {
  comments,
  createRepository,
  deliverables,
  eq,
  reviewRequests,
  versions,
  videoAnnotations,
  type ScopedRepository,
} from "@repo/db";
import type { TestDatabase } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "../src/actor.js";
import {
  loadActor,
  loadGuestActor,
  loadPolicyContext,
  loadViewData,
  toClientView,
  toGuestView,
  toStaffView,
} from "../src/load/index.js";
import { IDS, WS } from "../src/testing/fixtures.js";
import { seedDatabase, UUID } from "./db/seed.js";

let database: TestDatabase;
let repo: ScopedRepository;
let seed: ScopedRepository;

/** Text that must never reach a client or a guest. */
const SECRETS = [
  "Secret internal note",
  "Deleted words",
  "deleted-shape",
  "v-internal",
  "workspaces/ws-1/",
  "@starship.test",
];
const FORBIDDEN_KEYS = [
  "email",
  "audience",
  "taskId",
  "folderName",
  "createdById",
  "uploadedBy",
  "originalKey",
  "sizeBytes",
  "transcodeError",
  "isClientVisible",
  "clientDownloadEnabled",
  "isFinal",
  "rule",
  "clientId",
  "description",
  "rateCents",
];

const REFS = {
  projectIds: ["p-1", "p-2"],
  deliverableIds: ["d-1", "d-2", "d-3"],
  versionIds: ["v-1", "v-3", "v-internal"],
  commentVersionIds: ["v-1", "v-internal"],
  requestIds: [UUID.request],
};

beforeAll(async () => {
  database = await seedDatabase("authz_views");
  repo = createRepository(database.runtime.db).scoped({ workspaceId: WS });
  seed = createRepository(database.migrator.db).systemScope(WS, "test fixtures");
  // A newer internal version with another status: none of it may show outside.
  await seed.insert(versions).values({
    id: "v-internal",
    deliverableId: "d-1",
    versionNumber: 2,
    originalKey: `workspaces/${WS}/uploads/v-internal/original`,
    uploadedBy: IDS.editor,
    processingStatus: "ready",
    reviewStatus: "changes_requested",
  });
  await seed
    .update(deliverables)
    .set({ currentVersionId: "v-internal", status: "changes_requested" })
    .where(eq(deliverables.id, "d-1"));
  await seed.update(comments).set({ plainText: "Secret internal note" }).where(eq(comments.id, "c-internal"));
  await seed.insert(comments).values([
    {
      id: "c-reply-internal",
      versionId: "v-1",
      parentId: "c-client",
      audience: "internal",
      authorUserId: IDS.pm,
      body: {},
      plainText: "Secret internal note",
    },
    {
      id: "c-guest",
      versionId: "v-1",
      parentId: "c-client",
      audience: "client",
      guestIdentityId: UUID.guest,
      body: {},
      plainText: "Looks good",
    },
    {
      id: "c-deleted",
      versionId: "v-1",
      audience: "client",
      authorUserId: IDS.editor,
      frame: 768,
      body: { text: "Deleted words" },
      plainText: "Deleted words",
      deletedAt: new Date(),
    },
  ]);
  await seed.insert(videoAnnotations).values([
    { id: "an-deleted", versionId: "v-1", commentId: "c-deleted", elements: [{ id: "deleted-shape" }] as never },
    { id: "an-client", versionId: "v-1", commentId: "c-client", frameNumber: 12 },
  ]);
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

async function load(actor: Actor) {
  const ctx = await loadPolicyContext(repo, actor, REFS);
  return { ctx, data: await loadViewData(repo, REFS) };
}

const userActor = async (userId: string) => (await loadActor(repo, { userId }))!;
const guestActor = async () => (await loadGuestActor(repo, { guestId: UUID.guest, shareLinkId: "l-1" }))!;

/** Every view an audience can be given from the whole workspace. */
function everything(views: typeof toClientView | typeof toGuestView, { ctx, data }: Awaited<ReturnType<typeof load>>) {
  const present = <T>(rows: (T | null)[]) => rows.filter((row): row is T => row !== null);
  return {
    projects: present<object>(REFS.projectIds.map((id) => views.project(ctx, data, id))),
    deliverables: present(REFS.deliverableIds.map((id) => views.deliverable(ctx, data, id))),
    versions: present(REFS.versionIds.map((id) => views.version(ctx, data, id))),
    comments: present([...data.comments.keys()].sort().map((id) => views.comment(ctx, data, id))),
    requests: present(REFS.requestIds.map((id) => views.reviewRequest(ctx, data, id))),
  };
}

function keysOf(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keysOf(item, into);
  else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      keysOf(child, into);
    }
  }
  return into;
}

describe.each([
  ["client", () => userActor(IDS.client), toClientView],
  ["guest", guestActor, toGuestView],
] as const)("%s views", (_name, actor, views) => {
  it("show only client-visible content and leak nothing internal", async () => {
    const out = everything(views, await load(await actor()));
    expect(out.versions.map((v) => v.id)).toEqual(["v-1"]);
    expect(out.deliverables.map((d) => d.id)).toEqual(["d-1"]);
    expect(out.comments.map((c) => c.id)).toEqual(["c-client", "c-deleted", "c-guest"]);
    expect(out.requests).toEqual([]); // the open request is internal
    expect(out.versions[0]!.openRequest).toBeNull();
    // The newer internal version changes neither status, current version nor count.
    expect(out.deliverables[0]).toMatchObject({
      status: "in_review",
      versionCount: 1,
      currentVersion: { id: "v-1" },
    });
    const json = JSON.stringify(out);
    for (const secret of SECRETS) expect(json).not.toContain(secret);
    expect([...keysOf(out)].filter((key) => FORBIDDEN_KEYS.includes(key))).toEqual([]);
  });

  it("keeps no content and no author name of a deleted comment", async () => {
    const out = everything(views, await load(await actor()));
    expect(out.comments[1]).toMatchObject({
      id: "c-deleted",
      deleted: true,
      body: null,
      plainText: null,
      frame: null,
      annotations: [],
      author: { kind: "member", name: null, role: null },
      replyCount: 0,
    });
  });

  it("counts visible replies only and names people without emails (D1)", async () => {
    const out = everything(views, await load(await actor()));
    expect(out.comments[0]).toMatchObject({
      replyCount: 1,
      author: { kind: "client", name: "Carla", role: "client_reviewer" },
      annotations: [{ id: "an-client", frame: 12 }],
    });
    expect(out.comments[2]).toMatchObject({ author: { kind: "guest", name: "Gina", role: null } });
  });
});

describe("a client-stage request", () => {
  it("reaches the client with names and roles only", async () => {
    await seed.update(reviewRequests).set({ stage: "client" }).where(eq(reviewRequests.id, UUID.request));
    const { ctx, data } = await load(await userActor(IDS.client));
    const view = toClientView.version(ctx, data, "v-1")!;
    expect(view.openRequest).toMatchObject({ stage: "client", requestedBy: { name: "Ed", role: "editor" } });
    expect(view.openRequest!.reviewers.map((r) => r.name).sort()).toEqual(["Olga", "Priya"]);
    await seed.update(reviewRequests).set({ stage: "internal" }).where(eq(reviewRequests.id, UUID.request));
  });
});

describe("staff views", () => {
  it("include internal content and the open request, with _perm", async () => {
    const { ctx, data } = await load(await userActor(IDS.pm));
    expect(toStaffView.deliverable(ctx, data, "d-1")).toMatchObject({
      versionCount: 2,
      currentVersion: { id: "v-internal", reviewStatus: "changes_requested" },
    });
    const version = toStaffView.version(ctx, data, "v-1")!;
    expect(version.openRequest).toMatchObject({ stage: "internal", rule: "any" });
    expect(version.uploadedBy).toEqual({ name: "Ed", role: "editor" });
    expect(version._perm.actions).toContain("approve");
    expect(toStaffView.comment(ctx, data, "c-client")).toMatchObject({ audience: "client", replyCount: 2 });
    expect(toStaffView.comment(ctx, data, "c-deleted")).toMatchObject({ body: null, plainText: null });
    expect(toStaffView.reviewRequest(ctx, data, UUID.request)!.reviewers).toHaveLength(2);
    expect(toStaffView.project(ctx, data, "p-2")).toMatchObject({ clientId: "c-2" });
    expect(JSON.stringify(version)).not.toContain("@starship.test");
  });

  it("give a task-scoped editor only their task's content", async () => {
    const { ctx, data } = await load(await userActor(IDS.otherEditor));
    expect(toStaffView.deliverable(ctx, data, "d-3")).not.toBeNull();
    expect(toStaffView.deliverable(ctx, data, "d-1")).toBeNull();
    expect(toStaffView.comment(ctx, data, "c-client")).toBeNull();
  });

  it("refuse to render for another kind of actor", async () => {
    const { ctx, data } = await load(await userActor(IDS.client));
    expect(() => toStaffView.version(ctx, data, "v-1")).toThrow(/member view/);
  });
});
