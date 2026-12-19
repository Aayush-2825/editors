/**
 * B2c: unarchive, and archive on the same locked command (§6.6), with the task
 * recomputed; delete decides from rows read under the same locks.
 */
import { auditLogs, deliverables, eq, generateId, shareLinks, versions, workspaces } from "@repo/db/testing";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, handle } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import {
  as,
  category,
  deliverableRow,
  HEADERS,
  ids,
  json,
  open,
  startReviewsHarness,
  stopHarness,
  world,
  type Who,
} from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);
beforeEach(async () => {
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
});

const call = (verb: "archive" | "unarchive", who: Who, id: string, expectedRowVersion: number) =>
  as(who, "POST", `/videos/assets/${id}/${verb}`, { expectedRowVersion });

async function archived() {
  const w = await world();
  await handle.db.update(deliverables).set({ isArchived: true }).where(eq(deliverables.id, w.deliverableId));
  return { ...w, rowVersion: (await deliverableRow(w.deliverableId)).rowVersion };
}

const audits = async (id: string) =>
  (await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, id))).map((row) => [row.action, row.actorUserId]);

describe("unarchive", () => {
  it("is for owners and PMs, and writes its audit row with the change", async () => {
    const w = await archived();
    expect((await call("unarchive", "editor", w.deliverableId, w.rowVersion)).statusCode).toBe(403);
    expect((await call("unarchive", "writer", w.deliverableId, w.rowVersion)).statusCode).toBe(404);
    expect((await call("unarchive", "editor2", w.deliverableId, w.rowVersion)).statusCode).toBe(404);
    expect((await call("unarchive", "client2", w.deliverableId, w.rowVersion)).statusCode).toBe(404);
    expect((await call("unarchive", "client", w.deliverableId, w.rowVersion)).statusCode).toBe(403);
    expect((await call("unarchive", "pm", "asset-b", 0)).statusCode).toBe(404);

    const detail = await as("pm", "GET", `/videos/versions/${w.versionId}`);
    expect(json(detail).asset).toMatchObject({ isArchived: true });

    const done = await call("unarchive", "pm", w.deliverableId, w.rowVersion);
    expect(done.statusCode, done.body).toBe(200);
    expect(json(done)).toMatchObject({ asset: { isArchived: false, rowVersion: w.rowVersion + 1 } });
    expect((await deliverableRow(w.deliverableId)).isArchived).toBe(false);
    expect(await audits(w.deliverableId)).toEqual([["video.asset_unarchived", ids.pm]]);

    const again = await archived();
    expect((await call("unarchive", "owner", again.deliverableId, again.rowVersion)).statusCode).toBe(200);
  });

  it("answers a stale copy with the current row, and a wrong state with INVALID_TRANSITION", async () => {
    const w = await archived();
    const stale = await call("unarchive", "pm", w.deliverableId, w.rowVersion + 5);
    expect([stale.statusCode, json(stale).code]).toEqual([409, "STALE_RESOURCE"]);
    expect(json(stale).current).toMatchObject({ isArchived: true, rowVersion: w.rowVersion });

    const twice = await call("archive", "pm", w.deliverableId, w.rowVersion);
    expect([twice.statusCode, json(twice).code]).toEqual([409, "INVALID_TRANSITION"]);

    const live = await world();
    const not = await call("unarchive", "pm", live.deliverableId, (await deliverableRow(live.deliverableId)).rowVersion);
    expect([not.statusCode, json(not).code]).toEqual([409, "INVALID_TRANSITION"]);
    expect(await audits(live.deliverableId)).toEqual([]);
  });

  it("is refused in a read-only workspace", async () => {
    const w = await archived();
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    const response = await call("unarchive", "pm", w.deliverableId, w.rowVersion);
    expect(response.statusCode).toBe(403);
    expect(json(response).reason).toBe("read_only");
    expect((await deliverableRow(w.deliverableId)).isArchived).toBe(true);
  });

  it("moves the task both ways", async () => {
    const w = await world();
    // A second, unreviewed video of the same task keeps the task countable once the first is archived.
    const other = generateId();
    await handle.db
      .insert(deliverables)
      .values({ id: other, workspaceId: "a", projectId: "project-a", taskId: w.taskId, name: "B-roll" });
    await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    expect(await category(w.taskId)).toBe("in_review");

    const archive = await call("archive", "pm", w.deliverableId, (await deliverableRow(w.deliverableId)).rowVersion);
    expect(archive.statusCode, archive.body).toBe(200);
    expect(await category(w.taskId)).toBe("in_progress");

    const back = await call("unarchive", "pm", w.deliverableId, json(archive).asset.rowVersion);
    expect(back.statusCode, back.body).toBe(200);
    expect(await category(w.taskId)).toBe("in_review");
  });
});

describe("unarchive races", () => {
  const ROUNDS = 10;

  it("unarchive × unarchive: one wins, one audit row", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const w = await archived();
      const both = await Promise.all([
        call("unarchive", "pm", w.deliverableId, w.rowVersion),
        call("unarchive", "owner", w.deliverableId, w.rowVersion),
      ]);
      expect(both.map((r) => r.statusCode).sort(), both.map((r) => r.body).join()).toEqual([200, 409]);
      expect(await audits(w.deliverableId)).toHaveLength(1);
    }
  });

  const held = (id: string) => ({ table: "deliverables", id }) as const;

  it.each([
    ["archive", "INVALID_TRANSITION"],
    ["unarchive", "STALE_RESOURCE"],
  ] as const)("archive × unarchive of an archived video, %s first: only the unarchive applies", async (order, code) => {
    const w = await archived();
    const archive = () => call("archive", "pm", w.deliverableId, w.rowVersion);
    const unarchive = () => call("unarchive", "owner", w.deliverableId, w.rowVersion);
    const [a, u] =
      order === "archive"
        ? await inOrder(held(w.deliverableId), archive, unarchive)
        : (await inOrder(held(w.deliverableId), unarchive, archive)).reverse();
    expect([a!.statusCode, u!.statusCode], a!.body + u!.body).toEqual([409, 200]);
    expect(json(a!).code).toBe(code);
    expect((await deliverableRow(w.deliverableId)).isArchived).toBe(false);
    expect(await audits(w.deliverableId)).toHaveLength(1);
  });

  const newVersion = (targetDeliverableId: string) =>
    as("editor", "POST", "/uploads", {
      intent: "new_version",
      projectId: "project-a",
      targetDeliverableId,
      fileName: "cut.mp4",
      size: 10,
      mime: "video/mp4",
    });

  // Upload initiate refuses an archived video before it takes any lock, so it never queues.
  it("unarchive × upload initiate: refused while the unarchive is uncommitted, accepted after", async () => {
    const w = await archived();
    const client = await handle.pool.connect();
    let unarchive: ReturnType<typeof call>;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [w.deliverableId]);
      let settled = false;
      unarchive = Promise.resolve(call("unarchive", "pm", w.deliverableId, w.rowVersion)).then((response) => {
        settled = true;
        return response;
      }) as ReturnType<typeof call>;
      await new Promise((resolve) => setTimeout(resolve, 300));
      const early = await newVersion(w.deliverableId);
      expect(early.statusCode, early.body).toBe(403);
      expect(settled, "the unarchive must still be waiting").toBe(false);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    expect((await unarchive).statusCode).toBe(200);
    const late = await newVersion(w.deliverableId);
    expect(late.statusCode, late.body).toBe(201);
    await as("editor", "POST", `/uploads/${json(late).id}/abort`);
  });
});

describe("delete reads under the locks", () => {
  /** Holds the deliverable row while `change` is uncommitted, so the delete has to wait for it. */
  async function deleteDuring(deliverableId: string, change: string, params: unknown[]) {
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [deliverableId]);
      await client.query(change, params);
      let settled = false;
      const pending = as("owner", "DELETE", `/videos/assets/${deliverableId}`).then((response) => {
        settled = true;
        return response;
      });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(settled, "the delete must wait on the deliverable row").toBe(false);
      await client.query("COMMIT");
      return await pending;
    } finally {
      client.release();
    }
  }

  it("refuses a video approved while it waited", async () => {
    const w = await world();
    const response = await deleteDuring(w.deliverableId, "UPDATE deliverables SET status = 'approved' WHERE id = $1", [
      w.deliverableId,
    ]);
    expect([response.statusCode, json(response).reason]).toEqual([403, "state"]);
    expect(await handle.db.select().from(versions).where(eq(versions.deliverableId, w.deliverableId))).toHaveLength(1);
  });
});

describe("archived video as clients and guests see it", () => {
  // Pins today's behaviour; B6 decides the sharing rule for archived work.
  it("a client and a share-link guest still see it", async () => {
    const w = await archived();
    const client = await as("client", "GET", `/videos/versions/${w.versionId}`);
    expect(client.statusCode, client.body).toBe(200);
    const portal = await as("client", "GET", "/portal");
    expect(portal.statusCode).toBe(200);
    expect(portal.body).toContain(w.deliverableId);

    const token = `t-${randomUUID()}`;
    await handle.db.insert(shareLinks).values({
      id: generateId(),
      workspaceId: "a",
      tokenHash: createHash("sha256").update(token).digest("hex"),
      scopeType: "deliverable",
      mode: "review",
      deliverableId: w.deliverableId,
    });
    const guest = await app.inject({ method: "GET", url: `/api/v1/share/${token}`, headers: HEADERS });
    expect(guest.statusCode, guest.body).toBe(200);
    expect(guest.body).toContain(w.versionId);
  });
});

