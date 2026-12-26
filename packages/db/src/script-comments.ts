/**
 * The move of `script_comments` into `comments` (SCRIPTS-V2-PLAN §2.3), one script at a time, by
 * the worker. The old table is only read: it is what the counts are checked against, and it stays
 * until someone says it may go.
 *
 * An old API may still be writing while this runs, so a script is done again whenever something
 * was added to it. What people did to a comment since it was moved is never undone.
 */
import { sql } from "drizzle-orm";
import { rawDatabase, type Database } from "./handle.js";

/** Resolved in the old table after anything that happened to the comment in the new one. */
const resolvedSince = sql`(o.resolved_at IS NOT NULL AND c.resolved_at IS NULL AND o.resolved_at > c.updated_at)`;

/** Exempt: a background job finds the scripts of every workspace, then moves each inside its own. */
export async function listScriptsWithOldComments(db: Database): Promise<{ workspaceId: string; scriptId: string }[]> {
  const { rows } = await rawDatabase(db).execute<{ workspaceId: string; scriptId: string }>(sql`
    SELECT DISTINCT o.workspace_id AS "workspaceId", o.script_id AS "scriptId"
    FROM script_comments o LEFT JOIN comments c ON c.id = o.id
    WHERE c.id IS NULL OR c.script_id IS DISTINCT FROM o.script_id OR ${resolvedSince}
    ORDER BY 1, 2`);
  return rows;
}

export class ScriptCommentCountError extends Error {
  constructor(
    readonly before: number,
    readonly after: number,
  ) {
    super(`${before} old comments, ${after} moved`);
    this.name = "ScriptCommentCountError";
  }
}

/** Moves the comments of one script; `ScriptCommentCountError`, and nothing moved, when not every one has its own row after. */
export async function moveScriptComments(db: Database, workspaceId: string, scriptId: string): Promise<{ converted: number; resolved: number }> {
  return rawDatabase(db).transaction(async (tx) => {
    const of = sql`o.workspace_id = ${workspaceId} AND o.script_id = ${scriptId}`;
    const inserted = await tx.execute(sql`
      INSERT INTO comments (id, workspace_id, script_id, script_block_id, author_user_id, body, plain_text, audience, resolved_at, created_at, updated_at)
      SELECT o.id, o.workspace_id, o.script_id, o.block_id, o.author_user_id,
        jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'paragraph', 'content',
          CASE WHEN o.body = '' THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('type', 'text', 'text', o.body)) END))),
        o.body, 'internal', o.resolved_at, o.created_at, greatest(o.created_at, o.resolved_at)
      FROM script_comments o WHERE ${of} ORDER BY o.id
      ON CONFLICT (id) DO NOTHING`);
    const resolved = await tx.execute(sql`
      UPDATE comments c SET resolved_at = o.resolved_at, updated_at = o.resolved_at
      FROM script_comments o
      WHERE ${of} AND c.id = o.id AND c.workspace_id = o.workspace_id AND c.script_id = o.script_id AND ${resolvedSince}`);
    const { rows } = await tx.execute<{ before: number; after: number }>(sql`
      SELECT count(*)::int AS before, count(c.id)::int AS after
      FROM script_comments o
      LEFT JOIN comments c ON c.id = o.id AND c.workspace_id = o.workspace_id AND c.script_id = o.script_id AND c.author_user_id = o.author_user_id
      WHERE ${of}`);
    const [counted] = rows;
    if (counted!.before !== counted!.after) throw new ScriptCommentCountError(counted!.before, counted!.after);
    return { converted: inserted.rowCount ?? 0, resolved: resolved.rowCount ?? 0 };
  });
}
