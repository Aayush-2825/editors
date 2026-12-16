/** The relay's claim, publish, backoff and dead-letter steps (§6.4) against a real database. */
import { randomUUID } from "node:crypto";
import { OUTBOX_MAX_ATTEMPTS } from "@repo/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  claimOutboxBatch,
  markOutboxDead,
  markOutboxFailed,
  markOutboxPublished,
  outboxStats,
} from "../src/outbox.js";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let database: TestDatabase;
const ws = randomUUID();

const q = (text: string, values: unknown[] = []) => database.runtime.pool.query(text, values);

async function append(count: number, type = "test.happened"): Promise<string[]> {
  const ids: string[] = [];
  for (let n = 0; n < count; n++) {
    const { rows } = await q(
      `insert into outbox_events (workspace_id, type, aggregate_type, aggregate_id, aggregate_seq, payload)
       values ($1, $2, 'thing', $3, 1, '{}') returning id::text`,
      [ws, type, randomUUID()],
    );
    ids.push(rows[0].id);
  }
  return ids;
}

const row = async (id: string) =>
  (await q(`select status, attempts, claimed_until, next_attempt_at, last_error, published_at from outbox_events where id = $1`, [id]))
    .rows[0];

beforeAll(async () => {
  database = await createTestDatabase("outbox");
  await database.migrator.pool.query(`insert into workspaces (id, name, slug) values ($1, 'W', 'w')`, [ws]);
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

beforeEach(async () => {
  await database.migrator.pool.query(`delete from outbox_events`);
});

describe("claimOutboxBatch", () => {
  it("claims due rows in id order, counts the attempt and holds them for the claim", async () => {
    const ids = await append(3);
    const claimed = await claimOutboxBatch(database.runtime.db, { limit: 2, claimSeconds: 30 });
    expect(claimed.map((event) => event.id)).toEqual(ids.slice(0, 2));
    expect(claimed[0]).toMatchObject({ workspaceId: ws, type: "test.happened", attempts: 1, aggregateSeq: 1 });
    expect((await row(ids[0]!)).status).toBe("claimed");
    expect((await row(ids[2]!)).status).toBe("pending");
    // Held rows are not due again until the claim ends.
    const next = await claimOutboxBatch(database.runtime.db, { limit: 10, claimSeconds: 30 });
    expect(next.map((event) => event.id)).toEqual([ids[2]]);
  });

  it("never gives one row to two concurrent relays", async () => {
    const ids = await append(40);
    const [a, b] = await Promise.all([
      claimOutboxBatch(database.runtime.db, { limit: 25, claimSeconds: 30 }),
      claimOutboxBatch(database.runtime.db, { limit: 25, claimSeconds: 30 }),
    ]);
    const all = [...a, ...b].map((event) => event.id);
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(ids.length);
  });

  it("takes a claim back once it expired (a relay crashed after claiming)", async () => {
    const [id] = await append(1);
    await claimOutboxBatch(database.runtime.db, { limit: 10, claimSeconds: 30 });
    await q(`update outbox_events set claimed_until = now() - interval '1 second', next_attempt_at = now() - interval '1 second' where id = $1`, [id]);
    const again = await claimOutboxBatch(database.runtime.db, { limit: 10, claimSeconds: 30 });
    expect(again.map((event) => [event.id, event.attempts])).toEqual([[id, 2]]);
  });
});

describe("after publishing", () => {
  it("marks claimed rows published", async () => {
    const ids = await append(2);
    await claimOutboxBatch(database.runtime.db, { limit: 10, claimSeconds: 30 });
    await markOutboxPublished(database.runtime.db, ids);
    for (const id of ids) {
      const current = await row(id);
      expect(current.status).toBe("published");
      expect(current.published_at).not.toBeNull();
      expect(current.claimed_until).toBeNull();
    }
  });

  it("backs a failure off into pending, then dead once the attempts are spent", async () => {
    const [id] = await append(1);
    const [claimed] = await claimOutboxBatch(database.runtime.db, { limit: 10, claimSeconds: 30 });
    expect(await markOutboxFailed(database.runtime.db, claimed!, "redis down")).toBe("pending");
    const backedOff = await row(id!);
    expect(backedOff).toMatchObject({ status: "pending", last_error: "redis down" });
    expect(new Date(backedOff.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
    expect(await claimOutboxBatch(database.runtime.db, { limit: 10, claimSeconds: 30 })).toEqual([]);

    // The tenth claim fails too: no more retries.
    await q(`update outbox_events set status = 'claimed', attempts = $2 where id = $1`, [id, OUTBOX_MAX_ATTEMPTS]);
    expect(await markOutboxFailed(database.runtime.db, { id: id!, attempts: OUTBOX_MAX_ATTEMPTS }, "still down")).toBe("dead");
    expect((await row(id!)).status).toBe("dead");
  });

  it("reports lag, pending and dead", async () => {
    const [a, b] = await append(2);
    await q(`update outbox_events set occurred_at = now() - interval '90 seconds' where id = $1`, [a]);
    await claimOutboxBatch(database.runtime.db, { limit: 1, claimSeconds: 30 });
    await markOutboxDead(database.runtime.db, a!, "poison");
    const stats = await outboxStats(database.runtime.db);
    expect(stats.dead).toBe(1);
    expect(stats.pending).toBe(1);
    expect(stats.lagSeconds).toBeLessThan(60);
    expect((await row(b!)).status).toBe("pending");
  });
});
