/**
 * Two requests that contend for one row, in a chosen order: the row is held while
 * each is started and seen to wait, then released. Postgres serves the waiters in
 * the order they arrived, so `first` commits first.
 */
import { waitForLockWaits } from "@repo/db/testing";
import { handle } from "./fixtures.js";

export async function inOrder<A, B>(
  held: {
    table:
      | "clients"
      | "canvases"
      | "canvas_edges"
      | "canvas_items"
      | "canvas_shapes"
      | "comments"
      | "deliverables"
      | "guest_identities"
      | "guest_sessions"
      | "invitations"
      | "notification_preferences"
      | "notifications"
      | "projects"
      | "workspace_members"
      | "project_access_requests"
      | "project_files"
      | "scripts"
      | "share_links"
      | "storyboards"
      | "tasks"
      | "versions"
      | "workspaces";
    /** One row, or several held together. */
    id: string | readonly string[];
    /** Defaults to `FOR UPDATE`. A workspace or a client is held `FOR NO KEY UPDATE`, as the commands hold it (§6.6). */
    lock?: "FOR UPDATE" | "FOR NO KEY UPDATE" | "FOR SHARE";
  },
  first: () => PromiseLike<A>,
  second: () => PromiseLike<B>,
): Promise<[A, B]> {
  const client = await handle.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT id FROM ${held.table} WHERE id = ANY($1) ${held.lock ?? "FOR UPDATE"}`, [[held.id].flat()]);
    const a = Promise.resolve(first());
    await waitForLockWaits(handle.pool, 1);
    const b = Promise.resolve(second());
    await waitForLockWaits(handle.pool, 2);
    await client.query("COMMIT");
    return await Promise.all([a, b]);
  } finally {
    // A no-op after the commit; releases the row if a wait above gave up.
    await client.query("ROLLBACK");
    client.release();
  }
}
