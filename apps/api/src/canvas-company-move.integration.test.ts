/** A project that moves to another company takes nothing published for the old one with it. */

import { and, asc, auditLogs, canvasPublications, canvases, clients, eq, outboxEvents, waitForLockWaits } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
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

beforeAll(async () => {
  await handle.db.insert(clients).values({ id: "client-a2", workspaceId: "a", name: "Company A2" });
  const w = await world();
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
