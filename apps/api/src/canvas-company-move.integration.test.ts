/** A project that moves to another company takes nothing published for the old one with it. */

import { and, asc, auditLogs, canvasPublications, canvases, clientProjectAccess, clients, eq, generateId, outboxEvents, waitForLockWaits, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { as, json, startReviewsHarness, stopHarness, world } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

const at = "/projects/project-a";
type Answer = { statusCode: number; json: () => unknown; body: string };
const ok = (answer: Answer, status = 200) => {
  expect(answer.statusCode, answer.body).toBe(status);
  return json(answer);
};
const publish = () => as("pm", "POST", `${at}/canvas/publications`, {});
const move = (clientId: string) => as("pm", "PATCH", at, { clientId });
const portal = () => as("client", "GET", `/portal${at}/canvas`);
const all = () => handle.db.select().from(canvasPublications).where(eq(canvasPublications.projectId, "project-a")).orderBy(asc(canvasPublications.number));
const newest = async () => (await all()).at(-1)!;

let video: Awaited<ReturnType<typeof world>>;
beforeAll(async () => {
  await handle.db.update(workspaceMembers).set({ clientId: "client-a" }).where(eq(workspaceMembers.id, "m-client2"));
  await handle.db.insert(clients).values({ id: "client-a2", workspaceId: "a", name: "Company A2" });
  const w = (video = await world());
  ok(await as("pm", "POST", `${at}/canvas/items`, { items: [{ kind: "deliverable", ref: { id: w.deliverableId }, x: 0, y: 0, width: 100, height: 100 }] }), 201);
});
/** Back with the first company, and a publication of theirs on show. */
beforeEach(async () => {
  ok(await move("client-a"));
  ok(await publish(), 201);
});

describe("moving a project", () => {
  it("withdraws what was published, in the same change, with an audit row and an event", async () => {
    const before = await newest();
    ok(await move("client-a2"));
    const after = await newest();
    expect(after.withdrawnAt).not.toBeNull();
    const audits = await handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, "canvas.withdrawn"), eq(auditLogs.targetId, "project-a")));
    expect(audits.map((row) => (row.metadata as { publicationId: string }).publicationId)).toContain(before.id);
    const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, "project-a"));
    const events = await handle.db.select().from(outboxEvents).where(eq(outboxEvents.type, "canvas.changed"));
    expect(events.some((event) => (event.payload as { canvasId: string }).canvasId === canvas!.id)).toBe(true);
  });

  const heldProject = { table: "projects", id: "project-a" } as const;

  it("after a publish that got there first: that publication is withdrawn too", async () => {
    const [published, moved] = await inOrder(heldProject, publish, () => move("client-a2"));
    expect([published.statusCode, moved.statusCode]).toEqual([201, 200]);
    expect((await all()).filter((row) => row.withdrawnAt === null)).toEqual([]);
  });

  it("before a publish: what is published afterwards stays", async () => {
    const [moved, published] = await inOrder(heldProject, () => move("client-a2"), publish);
    expect([moved.statusCode, published.statusCode]).toEqual([200, 201]);
    expect((await newest()).withdrawnAt).toBeNull();
  });

  it("is read by the old company until the move commits, and not after", async () => {
    const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, "project-a"));
    const holder = await handle.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM canvases WHERE id = $1 FOR UPDATE", [canvas!.id]);
      const moving = move("client-a2");
      const pending = Promise.resolve(moving);
      await waitForLockWaits(handle.pool, 1);
      expect(ok(await portal()).publication).not.toBeNull();
      await holder.query("COMMIT");
      ok(await pending);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    expect((await portal()).statusCode).toBe(404);
  });
});

/**
 * A publication that is on show although the project is another company's, as one that no
 * move withdrew would be: its company is asked at every read, and answers by itself.
 */
describe("a publication made for another company", () => {
  const survive = () => handle.db.update(canvasPublications).set({ withdrawnAt: null });

  async function outsiders() {
    const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, "project-a"));
    const link = await makeLink({ scopeType: "canvas", deliverableId: null, projectId: null, canvasId: canvas!.id });
    const browser = new Browser();
    ok(await browser.enter(link.token, { name: "Bo", email: "bo@two.test" }));
    return {
      guest: async () => ok(await browser.view(link.token)).canvas as unknown,
      play: async () => (await browser.send("GET", `/api/v1/share/${link.token}/hls/${video.versionId}/master.m3u8`)).json() as { code: string },
    };
  }

  it("is stamped with the company it was published for", async () => {
    expect((await newest()).clientId).toBe("client-a");
  });

  it("is read by nobody of the new one: not their portal, their notes or a guest's link", async () => {
    const { id } = await newest();
    const { guest, play } = await outsiders();
    // The control: before the move the link shows it and reaches its video.
    expect(await guest()).not.toBeNull();
    expect((await play()).code).toBe("HLS_NOT_READY");

    await handle.db.update(workspaceMembers).set({ clientId: "client-a2" }).where(eq(workspaceMembers.id, "m-client2"));
    ok(await move("client-a2"));
    await handle.db
      .insert(clientProjectAccess)
      .values({ id: generateId(), workspaceId: "a", clientId: "client-a2", memberId: "m-client2", projectId: "project-a" })
      .onConflictDoNothing();
    await survive();

    expect((await as("client2", "GET", `/portal${at}/canvas`)).statusCode).toBe(404);
    expect((await as("client2", "GET", `/canvas-publications/${id}/comments`)).statusCode).toBe(404);
    expect((await as("client2", "POST", `/canvas-publications/${id}/comments`, { body: "hi" })).statusCode).toBe(404);
    expect(await guest()).toBeNull();
    expect((await play()).code).not.toBe("HLS_NOT_READY");
  });

  it("and a withdrawn one no longer opens its videos to a canvas link", async () => {
    const { id } = await newest();
    const { play } = await outsiders();
    expect((await play()).code).toBe("HLS_NOT_READY");
    ok(await as("pm", "POST", `${at}/canvas/publications/${id}/withdraw`, {}));
    expect((await play()).code).not.toBe("HLS_NOT_READY");
  });
});
