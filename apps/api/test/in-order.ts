/**
 * Two requests that contend for one row, in a chosen order: the row is held while
 * each is started and seen to wait, then released. Postgres serves the waiters in
 * the order they arrived, so `first` commits first.
 */
import { handle } from "./fixtures.js";

async function waiting(count: number) {
  for (let tries = 0; tries < 200; tries++) {
    const { rows } = await handle.pool.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if (rows[0].n >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`expected ${count} requests waiting on a lock`);
}

export async function inOrder<A, B>(
  held: {
    table:
      | "clients"
      | "comments"
      | "deliverables"
      | "guest_identities"
      | "guest_sessions"
      | "notifications"
      | "projects"
      | "workspace_members"
      | "project_access_requests"
      | "project_files"
      | "share_links"
      | "tasks"
      | "versions"
      | "workspaces";
    id: string;
    /** Defaults to `FOR UPDATE`. A workspace or a client is held `FOR NO KEY UPDATE`, as the commands hold it (§6.6). */
    lock?: "FOR UPDATE" | "FOR NO KEY UPDATE";
  },
  first: () => PromiseLike<A>,
  second: () => PromiseLike<B>,
): Promise<[A, B]> {
  const client = await handle.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT id FROM ${held.table} WHERE id = $1 ${held.lock ?? "FOR UPDATE"}`, [held.id]);
    const a = Promise.resolve(first());
    await waiting(1);
    const b = Promise.resolve(second());
    await waiting(2);
    await client.query("COMMIT");
    return await Promise.all([a, b]);
  } finally {
    // A no-op after the commit; releases the row if a wait above gave up.
    await client.query("ROLLBACK");
    client.release();
  }
}
