/**
 * No N+1 (ARCHITECTURE §5.4): a whole request, from the actor to the rendered
 * views, costs the same number of queries for 1 deliverable and for 50.
 * Counted at the connection pool, so nothing can slip past the repository.
 */
import {
  canvases,
  canvasPublications,
  comments,
  createRepository,
  deliverables,
  guestIdentities,
  guestSessions,
  reviewRequestReviewers,
  reviewRequests,
  scripts,
  scriptVersions,
  shareLinks,
  storyboards,
  storyboardVersions,
  tasks,
  versions,
  videoAnnotations,
  type ScopedRepository,
} from "@repo/db";
import type { TestDatabase } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "../src/actor.js";
import {
  loadActor,
  loadGuestActor,
  loadPolicyContext,
  loadViewData,
  toClientView,
  toGuestView,
  toStaffView,
  type PolicyRefs,
} from "../src/load/index.js";
import { IDS, WS } from "../src/testing/fixtures.js";
import { seedDatabase } from "./db/seed.js";

const PAGE = 50;
const uuid = (kind: number, n: number) =>
  `00000000-0000-4000-9000-${String(kind * 1000 + n).padStart(12, "0")}`;

interface Page {
  deliverableIds: string[];
  versionIds: string[];
  taskIds: string[];
  commentIds: string[];
  requestIds: string[];
}

let database: TestDatabase;
let repo: ScopedRepository;
const page: Page = { deliverableIds: [], versionIds: [], taskIds: [], commentIds: [], requestIds: [] };

beforeAll(async () => {
  database = await seedDatabase("authz_queries");
  repo = createRepository(database.runtime.db).scoped({ workspaceId: WS });
  const seed = createRepository(database.migrator.db).systemScope(WS, "test fixtures");

  // 50 full rows: a task, a client-visible deliverable and version, a comment
  // with an annotation and an open client-stage request with a reviewer each.
  for (let n = 0; n < PAGE; n++) {
    const [taskId, deliverableId, versionId, commentId, requestId] = [
      `t-n${n}`,
      `d-n${n}`,
      `v-n${n}`,
      `c-n${n}`,
      uuid(1, n),
    ];
    await seed.insert(tasks).values({
      id: taskId,
      projectId: "p-1",
      statusId: "st-in_review",
      assigneeId: IDS.otherEditor,
      title: `Cut ${n}`,
    });
    await seed
      .insert(deliverables)
      .values({ id: deliverableId, projectId: "p-1", taskId, name: `Cut ${n}`, createdById: IDS.otherEditor });
    await seed.insert(versions).values({
      id: versionId,
      deliverableId,
      versionNumber: 1,
      originalKey: `workspaces/${WS}/uploads/${versionId}/original`,
      uploadedBy: IDS.otherEditor,
      processingStatus: "ready",
      reviewStatus: "in_review",
      isClientVisible: true,
    });
    await seed.insert(comments).values({
      id: commentId,
      versionId,
      audience: "client",
      authorUserId: IDS.client,
      body: {},
      plainText: "Tighten the cut",
    });
    await seed.insert(videoAnnotations).values({ id: `an-n${n}`, versionId, commentId });
    await seed.insert(reviewRequests).values({
      id: requestId,
      projectId: "p-1",
      deliverableId,
      versionId,
      stage: "client",
      statusBefore: "internal_approved",
      requestedBy: IDS.pm,
    });
    await seed
      .insert(reviewRequestReviewers)
      .values({ id: uuid(2, n), requestId, userId: IDS.client });
    page.deliverableIds.push(deliverableId);
    page.versionIds.push(versionId);
    page.taskIds.push(taskId);
    page.commentIds.push(commentId);
    page.requestIds.push(requestId);
  }

  // A project link, so one guest sees the whole page.
  await seed
    .insert(shareLinks)
    .values({ id: "l-guest-page", tokenHash: "hash-page", scopeType: "project", projectId: "p-1" });
  await seed.insert(guestIdentities).values({
    id: uuid(3, 0),
    shareLinkId: "l-guest-page",
    email: "page@client.example",
    displayName: "Page guest",
  });
  await seed.insert(guestSessions).values({
    id: uuid(3, 1),
    shareLinkId: "l-guest-page",
    guestIdentityId: uuid(3, 0),
    displayName: "Page guest",
    tokenHash: "hash-page-session",
    lastSeenAt: new Date(),
    expiresAt: new Date(Date.now() + 3_600_000),
  });
}, 120_000);

afterAll(async () => {
  await database?.drop();
});

const first = (size: number): Page => ({
  deliverableIds: page.deliverableIds.slice(0, size),
  versionIds: page.versionIds.slice(0, size),
  taskIds: page.taskIds.slice(0, size),
  commentIds: page.commentIds.slice(0, size),
  requestIds: page.requestIds.slice(0, size),
});

/** Runs `work` and returns its result with the number of queries it sent. */
async function counted<T>(work: () => Promise<T>): Promise<{ result: T; queries: number }> {
  const spy = vi.spyOn(database.runtime.pool, "query");
  try {
    const result = await work();
    return { result, queries: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
}

const viewsFor = (actor: Actor) =>
  actor.kind === "member" ? toStaffView : actor.kind === "client" ? toClientView : toGuestView;

/** A list page or a version page, as a route would serve it. */
async function request(loadWho: () => Promise<Actor | null>, shape: "list" | "detail", size: number) {
  const rows = first(size);
  const actor = await counted(async () => (await loadWho())!);
  const refs: PolicyRefs =
    shape === "list"
      ? { deliverableIds: rows.deliverableIds }
      : { versionIds: rows.versionIds, commentVersionIds: rows.versionIds };
  const context = await counted(() => loadPolicyContext(repo, actor.result, refs));
  const data = await counted(() =>
    loadViewData(
      repo,
      shape === "list"
        ? { deliverableIds: rows.deliverableIds }
        : { versionIds: rows.versionIds, commentVersionIds: rows.versionIds },
    ),
  );
  const views = viewsFor(actor.result);
  const rendering = await counted(async () =>
    (shape === "list" ? rows.deliverableIds : rows.versionIds).map((id) =>
      shape === "list"
        ? views.deliverable(context.result, data.result, id)
        : views.version(context.result, data.result, id),
    ),
  );
  return {
    shown: rendering.result.filter((view) => view !== null).length,
    queries: {
      actor: actor.queries,
      context: context.queries,
      data: data.queries,
      rendering: rendering.queries,
    },
  };
}

const PROFILES: [string, () => Promise<Actor | null>][] = [
  ["pm", () => loadActor(repo, { userId: IDS.pm })],
  ["task-scoped editor", () => loadActor(repo, { userId: IDS.otherEditor })],
  ["client", () => loadActor(repo, { userId: IDS.client })],
  ["guest", () => loadGuestActor(repo, { sessionId: uuid(3, 1), shareLinkId: "l-guest-page" })],
];

/** Workspace, deliverables, projects, versions (and requests); then the page content. */
const EXPECTED = { list: { context: 4, data: 3 }, detail: { context: 5, data: 3 } } as const;

describe("constant query count", () => {
  for (const shape of ["list", "detail"] as const) {
    it.each(PROFILES.map(([name], i) => [name, i] as const))(`${shape} page: %s`, async (_name, i) => {
      const one = await request(PROFILES[i]![1], shape, 1);
      const many = await request(PROFILES[i]![1], shape, PAGE);
      // Every row is really loaded and rendered, so the counts mean something.
      expect(one.shown).toBe(1);
      expect(many.shown).toBe(PAGE);
      expect(many.queries).toEqual(one.queries);
      // The exact numbers, so a counter that counted nothing could not pass.
      expect(many.queries).toEqual({ actor: 1, ...EXPECTED[shape], rendering: 0 });
      // §5.4: the actor's grants and the policy context together stay within six.
      expect(many.queries.actor + many.queries.context).toBeLessThanOrEqual(6);
    });
  }

  it("scripts cost one query more, for one or for fifty, and only when they are asked for", async () => {
    const scriptIds = Array.from({ length: PAGE }, (_, n) => `s-n${n}`);
    const scriptVersionIds = scriptIds.map((id) => `${id}-v`);
    const seed = createRepository(database.migrator.db).systemScope(WS, "test fixtures");
    await seed.insert(scripts).values(scriptIds.map((id) => ({ id, projectId: "p-1", title: id })));
    await seed.insert(scriptVersions).values(
      scriptIds.map((scriptId) => ({ id: `${scriptId}-v`, scriptId, versionNumber: 1, title: scriptId, label: "v1", content: [] })),
    );
    await seed.insert(comments).values(
      scriptIds.map((scriptId) => ({
        id: `${scriptId}-c`, scriptId, scriptVersionId: `${scriptId}-v`, audience: "client" as const, authorUserId: IDS.client, body: {}, plainText: "Shorter",
      })),
    );
    const actor = (await loadActor(repo, { userId: IDS.otherEditor }))!;
    const load = async (size: number, refs: (n: number) => PolicyRefs) => {
      const { result, queries } = await counted(() => loadPolicyContext(repo, actor, refs(size)));
      expect(result.scripts.size).toBe(size);
      return queries;
    };
    for (const [name, refs, expected] of [
      // The workspace and the scripts.
      ["a list", (n: number) => ({ scriptIds: scriptIds.slice(0, n) }), 2],
      // With the open requests of the versions.
      ["versions", (n: number) => ({ scriptVersionIds: scriptVersionIds.slice(0, n) }), 3],
      // A comment does not say what it is about: the videos and tasks are asked first.
      ["comments", (n: number) => ({ commentIds: scriptIds.slice(0, n).map((id) => `${id}-c`) }), 6],
    ] as const) {
      expect([name, await load(1, refs), await load(PAGE, refs)]).toEqual([name, expected, expected]);
    }
  });

  it("boards and their versions cost the same for one as for fifty", async () => {
    const storyboardIds = Array.from({ length: PAGE }, (_, n) => uuid(4, n));
    const versionIds = storyboardIds.map((_, n) => uuid(5, n));
    const seed = createRepository(database.migrator.db).systemScope(WS, "test fixtures");
    await seed.insert(storyboards).values(storyboardIds.map((id) => ({ id, projectId: "p-1", title: "B" })));
    await seed.insert(storyboardVersions).values(
      storyboardIds.map((storyboardId, n) => ({ id: versionIds[n]!, storyboardId, versionNumber: 1, title: "B", aspectRatio: "16:9" as const, label: "v1", publishedById: IDS.pm })),
    );
    const actor = (await loadActor(repo, { userId: IDS.pm }))!;
    for (const [name, refs, expected] of [
      ["boards", (n: number) => ({ storyboardIds: storyboardIds.slice(0, n) }), 2],
      ["versions", (n: number) => ({ storyboardVersionIds: versionIds.slice(0, n) }), 3],
    ] as const) {
      const load = async (size: number) => (await counted(() => loadPolicyContext(repo, actor, refs(size)))).queries;
      expect([name, await load(1), await load(PAGE)]).toEqual([name, expected, expected]);
    }
  });

  it("canvases and their publications cost the same for one as for fifty", async () => {
    const seed = createRepository(database.migrator.db).systemScope(WS, "test fixtures");
    const canvasId = uuid(6, 0);
    const publicationIds = Array.from({ length: PAGE }, (_, n) => uuid(7, n));
    await seed.insert(canvases).values({ id: canvasId, projectId: "p-1" });
    await seed.insert(canvasPublications).values(
      publicationIds.map((id, n) => ({ id, projectId: "p-1", canvasId, number: n + 1, publishedById: IDS.pm })),
    );
    const actor = (await loadActor(repo, { userId: IDS.pm }))!;
    const load = async (size: number) => {
      const { result, queries } = await counted(() => loadPolicyContext(repo, actor, { canvasIds: ["p-1"], canvasPublicationIds: publicationIds.slice(0, size) }));
      expect(result.canvasPublications.size).toBe(size);
      return queries;
    };
    const one = await load(1);
    expect(one).toBeGreaterThan(0);
    expect(await load(PAGE)).toBe(one);
  });

  it("stays within six when every kind of ref is asked for at once", async () => {
    const actor = await counted(() => loadActor(repo, { userId: IDS.otherEditor }));
    const everything = (size: number): PolicyRefs => {
      const rows = first(size);
      return {
        projectIds: ["p-1"],
        ...rows,
        commentVersionIds: rows.versionIds,
        shareLinkIds: ["l-1"],
        payoutRequestIds: ["po-1"],
      };
    };
    const one = await counted(() => loadPolicyContext(repo, actor.result!, everything(1)));
    const many = await counted(() => loadPolicyContext(repo, actor.result!, everything(PAGE)));
    expect(many.result.deliverables.size).toBeGreaterThanOrEqual(PAGE);
    expect(many.queries).toBe(one.queries);
    expect(actor.queries + many.queries).toBeLessThanOrEqual(6);
  });
});
