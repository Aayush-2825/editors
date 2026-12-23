/**
 * The Inbox (ARCHITECTURE F10): what the consumer folds together, the four tabs,
 * the access check when it is opened, and reading and archiving a whole group.
 */
import { consumeInbox } from "@repo/events/consumers";
import { clients, deliverables, eq, generateId, notifications, projectMemberAssignments, projects, versions, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { consumerEventOf, eventRows, inboxOf, runInbox } from "../test/consume.js";
import { analyzeTestDatabase, handle } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { as, ids, json, open, requestRow, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";
import { queriesOf } from "../test/queries.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);
beforeEach(async () => void (await handle.db.delete(notifications).where(eq(notifications.workspaceId, "a"))));

type Tab = "needs_review" | "mentions" | "assigned" | "updates";
const list = async (who: Who, tab: Tab, query = "") => {
  const response = await as(who, "GET", `/inbox?tab=${tab}${query}`);
  expect(response.statusCode, response.body).toBe(200);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a parsed answer, as `json` gives it
  return json(response) as { items: Record<string, any>[]; nextCursor: string | null };
};
const counts = async (who: Who) => json(await as(who, "GET", "/inbox/count")).counts as Record<Tab, number>;
const act = (who: Who, id: string, what: "read" | "archive", payload?: object) => as(who, "POST", `/inbox/${id}/${what}`, payload);
const rowOf = async (id: string) => (await handle.db.select().from(notifications).where(eq(notifications.id, id)))[0]!;

/** A comment by the project manager on the editor's version, and its event. */
async function comment(versionId: string, body: string, who: Who = "pm", over: object = {}) {
  const response = await as(who, "POST", `/videos/versions/${versionId}/comments`, { frame: null, body, ...over });
  expect(response.statusCode, response.body).toBe(201);
  return json(response).comment.id as string;
}
const consumeOf = async (aggregateId: string) => {
  const [event] = await eventRows(handle, [aggregateId]);
  return () => consumeInbox({ db: handle.db }, consumerEventOf(event!));
};
/** `count` comments, delivered one after the other. */
async function told(versionId: string, ...bodies: string[]) {
  for (const body of bodies) await runInbox(handle, [await comment(versionId, body)]);
}
const direct = (over: Partial<typeof notifications.$inferInsert> = {}) => ({
  id: generateId(), workspaceId: "a", userId: ids.editor, type: "task_assigned" as const, title: "A task", body: "Do it", ...over,
});

describe("folding", () => {
  it("what comes within ten minutes about one thing is one item, the newest, with its size", async () => {
    const w = await world();
    await told(w.versionId, "One", "Two", "Three");
    const { items } = await list("editor", "updates");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "notification", type: "video_comment", title: "pm commented on Hero", body: "Three", groupSize: 3, isRead: false, available: true,
      actor: { name: "pm" }, project: { id: "project-a" }, linkUrl: `/projects/project-a/videos/${w.versionId}`,
    });
    // Folded once: every older row points at the newest, not at one another.
    const rows = await inboxOf(handle, ids.editor!, "video_comment");
    expect(rows.filter((row) => row.groupedIntoId === items[0]!.id)).toHaveLength(2);
    expect((await counts("editor")).updates).toBe(1);
    // The older route still lists each of them.
    expect(json(await as("editor", "GET", "/notifications")).notifications).toHaveLength(3);
  });

  it.each([
    ["it was read", { readAt: new Date() }],
    ["it was archived", { archivedAt: new Date() }],
    ["it is older than ten minutes", { createdAt: new Date(Date.now() - 11 * 60_000) }],
  ])("not when %s", async (_why, set) => {
    const w = await world();
    await told(w.versionId, "One");
    await handle.db.update(notifications).set(set).where(eq(notifications.userId, ids.editor!));
    await told(w.versionId, "Two");
    expect((await inboxOf(handle, ids.editor!, "video_comment")).filter((row) => row.groupedIntoId !== null)).toEqual([]);
  });

  it("not across two things, nor across two people", async () => {
    const [w, other] = [await world(), await world()];
    await told(w.versionId, "One");
    await told(other.versionId, "Two");
    await handle.db.insert(notifications).values(direct({ userId: ids.pm2, type: "video_comment", groupKey: `comments:${w.versionId}` }));
    await told(w.versionId, "Three");
    expect((await list("editor", "updates")).items.map((item) => item.groupSize)).toEqual([2, 1]);
    expect((await list("pm2", "updates")).items.map((item) => item.groupSize)).toEqual([1]);
  });

  it("two deliveries at once leave one item, never two", async () => {
    const w = await world();
    const [a, b] = [await consumeOf(await comment(w.versionId, "One")), await consumeOf(await comment(w.versionId, "Two"))];
    await inOrder({ table: "workspace_members", id: "m-editor" }, a, b);
    const { items } = await list("editor", "updates");
    expect(items.map((item) => item.groupSize)).toEqual([2]);
  });

  it("archiving races a new arrival, both orders: the new one is never archived unseen", async () => {
    for (const archiveFirst of [true, false]) {
      const w = await world();
      await told(w.versionId, "One");
      const seen = (await list("editor", "updates")).items[0]!.id as string;
      const arrive = await consumeOf(await comment(w.versionId, "Two"));
      const archive = () => act("editor", seen, "archive");
      const held = { table: "notifications", id: seen } as const;
      await (archiveFirst ? inOrder(held, archive, arrive) : inOrder(held, arrive, archive));
      const { items } = await list("editor", "updates");
      expect(items.map((item) => item.body), `archive first: ${archiveFirst}`).toEqual(["Two"]);
      expect(items[0]!.groupSize).toBe(archiveFirst ? 1 : 2);
      expect((await rowOf(seen)).archivedAt).not.toBeNull();
      await handle.db.delete(notifications).where(eq(notifications.userId, ids.editor!));
    }
  });
});

describe("reading and archiving", () => {
  it("holds nothing of a group while it waits for its item, which an arrival takes first", async () => {
    const w = await world();
    await told(w.versionId, "One", "Two");
    const rows = await inboxOf(handle, ids.editor!, "video_comment");
    const [item, older] = [rows.find((row) => row.groupedIntoId === null)!, rows.find((row) => row.groupedIntoId !== null)!];
    // Rewritten last, the item lies behind the older one: a change without the lock would take that one first.
    await handle.db.update(notifications).set({ body: "Two" }).where(eq(notifications.id, item.id));
    const arrival = await handle.pool.connect();
    try {
      await arrival.query("BEGIN");
      await arrival.query("SELECT id FROM notifications WHERE id = $1 FOR UPDATE", [item.id]);
      const archive = Promise.resolve(act("editor", item.id, "archive"));
      for (let tries = 0; tries < 200; tries++) {
        const { rows: waits } = await handle.pool.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
        if (waits.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await expect(arrival.query("SELECT id FROM notifications WHERE id = $1 FOR UPDATE NOWAIT", [older.id])).resolves.toBeTruthy();
      await arrival.query("COMMIT");
      expect((await archive).statusCode).toBe(200);
    } finally {
      await arrival.query("ROLLBACK");
      arrival.release();
    }
  });

  it("acts on the whole group, and back", async () => {
    const w = await world();
    await told(w.versionId, "One", "Two");
    const { id } = (await list("editor", "updates")).items[0]!;
    const states = async () => (await inboxOf(handle, ids.editor!, "video_comment")).map((row) => row.readAt !== null);
    expect(json(await act("editor", id, "read", { read: true }))).toEqual({ ok: true });
    expect(await states()).toEqual([true, true]);
    expect((await counts("editor")).updates).toBe(0);
    expect((await list("editor", "updates")).items[0]).toMatchObject({ isRead: true });
    expect((await act("editor", id, "read", { read: false })).statusCode).toBe(200);
    expect(await states()).toEqual([false, false]);
    expect((await act("editor", id, "archive")).statusCode).toBe(200);
    expect((await list("editor", "updates")).items).toEqual([]);
    expect((await counts("editor")).updates).toBe(0);
    expect((await inboxOf(handle, ids.editor!)).every((row) => row.archivedAt !== null)).toBe(true);
  });

  it("keeps the time it was first read", async () => {
    const readAt = new Date(Date.now() - 60_000);
    const row = direct({ readAt });
    await handle.db.insert(notifications).values(row);
    await act("editor", row.id, "read", { read: true });
    expect((await rowOf(row.id)).readAt).toEqual(readAt);
  });

  it("is only for one's own", async () => {
    const row = direct();
    await handle.db.insert(notifications).values(row);
    for (const what of ["read", "archive"] as const) {
      for (const who of ["pm", "owner", "client"] as const) {
        const refused = await act(who, row.id, what, what === "read" ? { read: true } : undefined);
        expect([refused.statusCode, json(refused).code]).toEqual([404, "NOTIFICATION_NOT_FOUND"]);
      }
    }
    expect(await rowOf(row.id)).toMatchObject({ readAt: null, archivedAt: null });
    expect((await list("pm", "assigned")).items).toEqual([]);
  });
});

describe("tabs", () => {
  it("put each kind in its place, and page through it", async () => {
    const at = (n: number) => new Date(Date.UTC(2030, 0, 1, 0, 0, n));
    await handle.db.insert(notifications).values([
      ...["mention", "dm"].map((type, n) => direct({ type: type as "dm", title: type, createdAt: at(n) })),
      ...["task_assigned", "raw_assigned"].map((type, n) => direct({ type: type as "task_assigned", title: type, createdAt: at(n) })),
      ...["review_requested", "billing", "delivered", "version_ready", "video_comment"].map((type, n) => direct({ type: type as "billing", title: type, createdAt: at(n) })),
    ]);
    const titles = async (tab: Tab) => (await list("editor", tab)).items.map((item) => item.title);
    expect(await titles("mentions")).toEqual(["dm", "mention"]);
    expect(await titles("assigned")).toEqual(["raw_assigned", "task_assigned"]);
    expect(await titles("updates")).toEqual(["video_comment", "version_ready", "delivered", "billing", "review_requested"]);
    expect(await counts("editor")).toEqual({ needs_review: 0, mentions: 2, assigned: 2, updates: 5 });

    const paged: string[] = [];
    let cursor = "";
    do {
      const page = await list("editor", "updates", `&limit=2${cursor}`);
      paged.push(...page.items.map((item) => item.title));
      cursor = page.nextCursor ? `&cursor=${page.nextCursor}` : "";
    } while (cursor);
    expect(paged).toEqual(await titles("updates"));
    const { nextCursor } = await list("editor", "updates", "&limit=2");
    expect((await as("editor", "GET", `/inbox?tab=mentions&cursor=${nextCursor}`)).statusCode).toBe(400);
    expect((await as("editor", "GET", "/inbox?tab=else")).statusCode).toBe(400);
  });

  it("Needs my review is live: only an open request where my own answer is still missing", async () => {
    const w = await world();
    const requestId = await open(w, "owner", { reviewers: [{ userId: ids.pm }, { userId: ids.pm2 }], rule: "all" });
    const mine = async (who: Who) => (await list(who, "needs_review")).items.filter((item) => item.id === requestId);
    const [item] = await mine("pm");
    expect(item).toMatchObject({
      kind: "review", title: "Hero v1", actor: { name: expect.any(String) }, project: { id: "project-a" }, linkUrl: `/projects/project-a/videos/${w.versionId}`,
    });
    expect(item!._perm.actions).toContain("approve");
    const before = (await counts("pm")).needs_review;
    expect(await mine("editor")).toEqual([]);
    expect(await mine("owner")).toEqual([]);

    // An archived video waits for nobody.
    await handle.db.update(deliverables).set({ isArchived: true }).where(eq(deliverables.id, w.deliverableId));
    expect(await mine("pm")).toEqual([]);
    expect((await counts("pm")).needs_review).toBe(before - 1);
    await handle.db.update(deliverables).set({ isArchived: false }).where(eq(deliverables.id, w.deliverableId));

    const decided = await as("pm", "POST", `/review-requests/${requestId}/decisions`, { decision: "approve" });
    expect(decided.statusCode, decided.body).toBeLessThan(300);
    expect(await mine("pm")).toEqual([]);
    expect((await counts("pm")).needs_review).toBe(before - 1);
    expect(await mine("pm2")).toHaveLength(1);

    // Cancelled with that answer still missing.
    const request = await requestRow(requestId);
    const cancelled = await as("owner", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: request.rowVersion });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(await mine("pm2")).toEqual([]);
  });
});

it("a client has an Inbox of their own: their review, by the portal, and nothing of the team's", async () => {
  const w = await world();
  await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
  const requestId = await open(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }] });
  await runInbox(handle, [requestId]);
  const review = (await list("client", "needs_review")).items.find((item) => item.id === requestId);
  expect(review).toMatchObject({ title: "Hero v1", linkUrl: `/portal/videos/${w.versionId}`, actor: { name: "pm" } });
  expect(review!._perm.actions).not.toContain("comment_internal");
  const { items } = await list("client", "updates");
  expect(items).toMatchObject([{ type: "review_requested", available: true, linkUrl: `/portal/videos/${w.versionId}` }]);
  await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, w.versionId));
  expect((await list("client", "updates")).items).toMatchObject([{ available: false, body: null }]);
  expect((await list("client", "needs_review")).items.filter((item) => item.id === requestId)).toEqual([]);
});

describe("the count of Needs my review is the list's", () => {
  const listed = async (who: Who, query = "&limit=100") => (await list(who, "needs_review", query)).items.map((item) => item.id as string);
  const clientRequest = async () => {
    const w = await world();
    await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
    return { ...w, requestId: await open(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }] }) };
  };
  type Asked = Awaited<ReturnType<typeof clientRequest>>;
  const internalRequest = async (): Promise<Asked> => {
    const w = await world();
    return { ...w, requestId: await open(w, "owner", { reviewers: [{ userId: ids.pm }] }) };
  };

  // Each leaves the request open and the seat waiting, and hides the video from its holder.
  it.each<[string, Who, () => Promise<Asked>, (w: Asked) => PromiseLike<unknown>]>([
    ["a version made internal", "client", clientRequest, (w) => handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, w.versionId))],
    ["a version in the bin", "pm", internalRequest, (w) => handle.db.update(versions).set({ processingStatus: "trashed" }).where(eq(versions.id, w.versionId))],
  ])("%s is in neither, and takes no place on a page", async (_what, who, ask, hide) => {
    const [stays, hidden] = [await ask(), await ask()];
    const before = (await counts(who)).needs_review;
    expect(before).toBe((await listed(who)).length);
    await hide(hidden);
    expect(await requestRow(hidden.requestId)).toMatchObject({ status: "open" });
    const now = await listed(who);
    expect(now).toContain(stays.requestId);
    expect(now).not.toContain(hidden.requestId);
    expect((await counts(who)).needs_review).toBe(before - 1);
    // The newest of all is the hidden one: a page of one still holds one.
    expect(await listed(who, "&limit=1")).toEqual([stays.requestId]);
  });

  it("a project given to another client leaves both", async () => {
    await clientRequest();
    expect((await counts("client")).needs_review).toBeGreaterThan(0);
    const belongsTo = (clientId: string) => handle.db.update(projects).set({ clientId }).where(eq(projects.id, "project-a"));
    await handle.db.insert(clients).values({ id: "client-other", workspaceId: "a", name: "Other" });
    await belongsTo("client-other");
    try {
      expect([await listed("client"), (await counts("client")).needs_review]).toEqual([[], 0]);
    } finally {
      await belongsTo("client-a");
    }
  });
});

describe("access is checked again when the Inbox is opened", () => {
  const GONE = { available: false, title: "This item is no longer available", body: null, linkUrl: null, project: null, actor: null };

  it("names nothing of a thing the person may no longer see, and shows it again with their access", async () => {
    const w = await world({ uploader: "editor2" });
    const place = generateId();
    await handle.db.insert(projectMemberAssignments).values({ id: place, workspaceId: "a", projectId: "project-a", memberId: "m-editor2" });
    await told(w.versionId, "A secret plan");
    expect((await list("editor2", "updates")).items[0]).toMatchObject({ available: true, body: "A secret plan" });
    await handle.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.id, place));
    const response = await as("editor2", "GET", "/inbox?tab=updates");
    expect(json(response).items).toMatchObject([GONE]);
    expect(response.body).not.toMatch(/secret|Hero|"pm"|project-a/);
    // It can still be cleared away.
    expect((await act("editor2", json(response).items[0].id, "archive")).statusCode).toBe(200);
  });

  it("covers every kind of target", async () => {
    const w = await world();
    const targets = [
      ["version", w.versionId], ["task", w.taskId], ["comment", await comment(w.versionId, "Hidden")], ["project", "project-a"],
      ["channel", "channel-a"], ["project_access_request", "request"], ["workspace", "a"],
    ] as const;
    await handle.db.insert(notifications).values(
      (["editor", "client", "writer"] as const).flatMap((who) =>
        targets.map(([targetType, targetId]) => direct({ userId: ids[who], type: "billing", projectId: "project-a", targetType, targetId, title: targetType })),
      ),
    );
    const open = async (who: Who) => (await list(who, "updates")).items.filter((item) => item.available).map((item) => item.title).sort();
    expect(await open("editor")).toEqual(["channel", "comment", "project", "project_access_request", "task", "version"]);
    // The comment is internal, a task and a channel are the team's.
    expect(await open("client")).toEqual(["project", "project_access_request", "version"]);
    // Off the project: only the room of the whole workspace, and a refusal, which names no project.
    expect(await open("writer")).toEqual(["channel"]);
    await handle.db.insert(notifications).values(direct({ userId: ids.writer, type: "project_access_decided", targetType: "project_access_request", targetId: "refused", title: "refused" }));
    expect(await open("writer")).toEqual(["channel", "refused"]);
  });

  it("a kind nobody taught it is shown to nobody", async () => {
    await handle.db.insert(notifications).values(direct({ type: "billing", targetType: "moon", targetId: "1" }));
    expect((await list("editor", "updates")).items).toMatchObject([GONE]);
  });
});

it("asks the database the same whatever the number of items", async () => {
  const w = await world();
  const fill = (count: number) =>
    handle.db.insert(notifications).values(
      Array.from({ length: count }, (_, n) =>
        direct({ type: "video_comment", projectId: "project-a", actor: { kind: "member", id: ids.pm }, ...(n % 2 ? { targetType: "version", targetId: w.versionId } : { targetType: "channel", targetId: "channel-a" }) }),
      ),
    );
  await fill(2);
  await analyzeTestDatabase();
  const small = await queriesOf(() => list("editor", "updates", "&limit=50"));
  await fill(48);
  const large = await queriesOf(() => list("editor", "updates", "&limit=50"));
  expect(small).toBeGreaterThan(0);
  expect(large).toBe(small);

  const asked = async () => void (await open(await world(), "editor", { reviewers: [{ userId: ids.pm2 }] }));
  await asked();
  await analyzeTestDatabase();
  expect((await list("pm2", "needs_review")).items).toHaveLength(1);
  const reviews = await queriesOf(() => list("pm2", "needs_review", "&limit=100"));
  for (let batch = 0; batch < 7; batch++) await Promise.all(Array.from({ length: 7 }, asked));
  await analyzeTestDatabase();
  expect((await list("pm2", "needs_review", "&limit=100")).items).toHaveLength(50);
  expect(await queriesOf(() => list("pm2", "needs_review", "&limit=100"))).toBe(reviews);
});

it("a read-only workspace still reads and clears its Inbox", async () => {
  const row = direct();
  await handle.db.insert(notifications).values(row);
  await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
  try {
    expect((await list("editor", "assigned")).items).toHaveLength(1);
    expect((await act("editor", row.id, "archive")).statusCode).toBe(200);
  } finally {
    await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
  }
});
