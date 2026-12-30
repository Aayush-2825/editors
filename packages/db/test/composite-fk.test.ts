import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTempDatabase } from "./temp-database.js";

/** Tables without a `workspace_id` column. Listed one by one: a new table must be added here. */
const TABLES_WITHOUT_WORKSPACE: Record<string, string> = {
  billing_document_counters: "invoice and receipt numbers run across the whole platform",
  users: "identity is shared by every workspace",
  sessions: "a sign-in session belongs to a user, not a workspace",
  accounts: "a sign-in credential belongs to a user",
  verifications: "email and reset tokens exist before any membership",
  two_factor: "a second factor belongs to a user",
  workspaces: "the tenant itself",
  processed_events: "consumer bookkeeping shared by every workspace (Invariant 1)",
};

/** Tables whose `workspace_id` may be NULL because they also hold platform rows. */
const TABLES_WITH_OPTIONAL_WORKSPACE: Record<string, string> = {
  access_requests: "submitted before the workspace exists",
  audit_logs: "platform and account events have no workspace",
  billing_webhook_events: "a provider event may match no workspace",
  consent_records: "consent can be given outside a workspace",
};

const GLOBAL_USER = "points at the global users table, which has no workspace_id";
const TREE_ORIGIN = "where a deleted row hung; that parent may be purged first, so no key";
const DELETION = "groups the rows of one delete; not a row";
const OUTBOX_EVENT = "an outbox event id; consumer records outlive pruned events, so no key";
const PUBLISHED_COPY = "a published version keeps the link as it was; no reader trusts it without authorizing again";
const BLOCK = "a block inside a script's document, which is not a row";

/** `*_id` columns that deliberately have no composite key. */
const EXEMPT_COLUMNS: Record<string, string> = {
  "access_requests.reviewed_by_user_id": GLOBAL_USER,
  "accounts.account_id": "identifier issued by the sign-in provider",
  "accounts.provider_id": "name of the sign-in provider",
  "accounts.user_id": GLOBAL_USER,
  "audit_logs.actor_user_id": GLOBAL_USER,
  "audit_logs.target_id": "polymorphic reference that must outlive its target",
  "billing_payment_attempts.external_id": "the payment page's id, issued by the billing provider",
  "billing_payment_attempts.external_payment_id": "identifier issued by the billing provider",
  "billing_payment_attempts.resolved_by_id": GLOBAL_USER,
  "billing_webhook_events.attempt_id": "the ledger of seen messages outlives the attempt it was about",
  "billing_webhook_events.event_id": "identifier issued by the billing provider",
  "channel_members.user_id": GLOBAL_USER,
  "channels.created_by_id": GLOBAL_USER,
  "comment_mentions.user_id": GLOBAL_USER,
  "comments.author_user_id": GLOBAL_USER,
  "canvas_items.created_by_id": GLOBAL_USER,
  "canvas_items.script_block_id": BLOCK,
  "canvas_publication_items.script_block_id": BLOCK,
  "canvas_publications.published_by_id": GLOBAL_USER,
  "canvases.created_by_id": GLOBAL_USER,
  "comments.script_block_id": BLOCK,
  "consent_records.user_id": GLOBAL_USER,
  "dashboard_layouts.user_id": GLOBAL_USER,
  "deliverables.created_by_id": GLOBAL_USER,
  "deliverables.deleted_by_id": GLOBAL_USER,
  "deliverables.payable_editor_id": GLOBAL_USER,
  "editor_compensation_profiles.user_id": GLOBAL_USER,
  "editor_ledger_entries.created_by_id": GLOBAL_USER,
  "editor_ledger_entries.editor_user_id": GLOBAL_USER,
  "email_deliveries.event_id": OUTBOX_EVENT,
  "email_deliveries.provider_message_id": "message id issued by the email provider",
  "guide_reads.user_id": GLOBAL_USER,
  "idempotency_keys.actor_id": "member, client or guest identity id: no single parent table",
  "invitations.inviter_id": GLOBAL_USER,
  "message_reactions.user_id": GLOBAL_USER,
  "message_mentions.user_id": GLOBAL_USER,
  "message_references.script_block_id": BLOCK,
  "messages.client_message_id": "the sender's own id of a send, not a row",
  "messages.author_user_id": GLOBAL_USER,
  "messages.pinned_by_user_id": GLOBAL_USER,
  "notification_preferences.user_id": GLOBAL_USER,
  "notifications.source_event_id": OUTBOX_EVENT,
  "notifications.target_id": "polymorphic reference to the notification's subject",
  "outbox_events.aggregate_id": "polymorphic: the id of whichever row the event is about",
  "processed_events.event_id": OUTBOX_EVENT,
  "payout_requests.editor_user_id": GLOBAL_USER,
  "payout_requests.reviewed_by_id": GLOBAL_USER,
  "project_containers.created_by_id": GLOBAL_USER,
  "project_containers.deleted_by_id": GLOBAL_USER,
  "project_containers.deleted_from_id": TREE_ORIGIN,
  "project_files.deleted_by_id": GLOBAL_USER,
  "project_files.deleted_from_id": TREE_ORIGIN,
  "project_files.deletion_id": DELETION,
  "project_folders.created_by_id": GLOBAL_USER,
  "project_access_requests.user_id": GLOBAL_USER,
  "project_member_assignments.assigned_by_id": GLOBAL_USER,
  "projects.created_by_id": GLOBAL_USER,
  "projects.deleted_by_id": GLOBAL_USER,
  "raw_assignments.assigned_by_id": GLOBAL_USER,
  "raw_folders.created_by_id": GLOBAL_USER,
  "raw_folders.deleted_by_id": GLOBAL_USER,
  "raw_folders.deleted_from_id": TREE_ORIGIN,
  "raw_folders.deletion_id": DELETION,
  "review_decisions.decided_by_id": "user or guest identity id, depending on decided_by_kind",
  "review_request_reviewers.user_id": GLOBAL_USER,
  "script_approvals.actor_user_id": GLOBAL_USER,
  "script_comments.author_user_id": GLOBAL_USER,
  "script_comments.block_id": "block inside the script document, not a row",
  "script_comments.resolved_by_user_id": GLOBAL_USER,
  "script_versions.created_by_user_id": GLOBAL_USER,
  "scripts.created_by_user_id": GLOBAL_USER,
  "script_block_tasks.block_id": BLOCK,
  "script_templates.created_by_id": GLOBAL_USER,
  "sessions.user_id": GLOBAL_USER,
  "sessions.active_organization_id": "session preference; membership is re-checked per request",
  "share_links.created_by_id": GLOBAL_USER,
  "storyboard_exports.requested_by_id": GLOBAL_USER,
  "storyboard_frames.script_block_id": BLOCK,
  "storyboard_images.uploaded_by_id": GLOBAL_USER,
  "storyboard_version_frames.deliverable_id": PUBLISHED_COPY,
  "storyboard_version_frames.script_block_id": BLOCK,
  "storyboard_version_frames.script_id": PUBLISHED_COPY,
  "storyboard_version_frames.task_id": PUBLISHED_COPY,
  "storyboard_versions.published_by_id": GLOBAL_USER,
  "canvas_shapes.created_by_id": GLOBAL_USER,
  "canvas_shapes.deleted_by_id": GLOBAL_USER,
  "storyboards.created_by_id": GLOBAL_USER,
  "share_links.token_key_id": "name of a signing key in the environment, never the key",
  "studio_guides.author_user_id": GLOBAL_USER,
  "tasks.assignee_id": GLOBAL_USER,
  "tasks.created_by_id": GLOBAL_USER,
  "tasks.upload_session_id": "the upload that made the task; sessions are removed, and it is only compared",
  "two_factor.user_id": GLOBAL_USER,
  "upload_reservations.upload_id": "multipart upload id issued by object storage",
  "upload_reservations.created_by_id": GLOBAL_USER,
  "upload_sessions.raw_folder_id": "judged again when the upload completes; a purged folder must not be held by old sessions",
  "upload_sessions.s3_upload_id": "multipart upload id issued by object storage",
  "upload_sessions.user_id": GLOBAL_USER,
  "versions.deleted_by_id": GLOBAL_USER,
  "user_view_preferences.user_id": GLOBAL_USER,
  "video_annotations.author_user_id": GLOBAL_USER,
  "workspace_invoices.external_id": "identifier issued by the billing provider",
  "workspace_invoices.recorded_by_id": GLOBAL_USER,
  "workspace_members.user_id": GLOBAL_USER,
  "workspace_resources.uploaded_by_user_id": GLOBAL_USER,
};

/**
 * Composite keys that clear only the reference column (`ON DELETE SET NULL (col)`,
 * PostgreSQL 15+). Drizzle cannot declare them, so they live in raw migration SQL
 * and are checked here by name instead of by the schema snapshot.
 */
const SET_NULL_COLUMN_FKS: Record<string, string> = {
  comments_ws_canvas_item_fk: "canvas_item_id",
  deliverables_ws_task_fk: "task_id",
  invitations_ws_client_fk: "client_id",
  project_files_ws_task_fk: "task_id",
  projects_ws_client_fk: "client_id",
  script_approvals_ws_version_fk: "version_id",
  scripts_ws_converted_project_fk: "converted_project_id",
  scripts_ws_project_fk: "project_id",
  storyboard_frames_ws_deliverable_fk: "deliverable_id",
  storyboard_frames_ws_script_fk: "script_id",
  storyboard_frames_ws_task_fk: "task_id",
  storyboards_ws_deliverable_fk: "deliverable_id",
  workspace_members_ws_client_fk: "client_id",
};

/** Tables created from A4 on: text ids must hold a UUID string (D18). */
const D18_TABLES = [
  "canvas_edges",
  "canvas_items",
  "canvas_publications",
  "canvas_shapes",
  "canvases",
  "project_containers",
  "raw_assignments",
  "raw_folders",
  "project_access_requests",
  "email_deliveries",
  "guest_identities",
  "guest_sessions",
  "project_files",
  "review_decisions",
  "review_request_reviewers",
  "review_requests",
  "script_templates",
  "storyboard_exports",
  "storyboard_frames",
  "storyboard_images",
  "storyboard_versions",
  "storyboards",
  "upload_sessions",
];

let database: Awaited<ReturnType<typeof createTempDatabase>>;

const query = async <Row extends object>(text: string, values: unknown[] = []) =>
  (await database.handle.pool.query<Row>(text, values)).rows;

beforeAll(async () => {
  database = await createTempDatabase("fk");
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

describe("composite tenant foreign keys", () => {
  it("names every table with a missing or optional workspace_id", async () => {
    const rows = await query<{ table: string; nullable: string | null }>(`
      select t.table_name as "table", c.is_nullable as nullable
      from information_schema.tables t
      left join information_schema.columns c
        on c.table_schema = t.table_schema and c.table_name = t.table_name
       and c.column_name = 'workspace_id'
      where t.table_schema = 'public' and t.table_type = 'BASE TABLE'`);

    const named = (nullable: string | null) =>
      rows.filter((r) => r.nullable === nullable).map((r) => r.table).sort();
    expect(named(null)).toEqual(Object.keys(TABLES_WITHOUT_WORKSPACE).sort());
    expect(named("YES")).toEqual(Object.keys(TABLES_WITH_OPTIONAL_WORKSPACE).sort());
  });

  it("covers every *_id column with a composite key or a stated exemption", async () => {
    const columns = await query<{ name: string }>(`
      select table_name || '.' || column_name as name
      from information_schema.columns
      where table_schema = 'public' and column_name like '%\\_id' and column_name <> 'workspace_id'`);
    // Keys that pair the child's workspace_id with the parent's workspace_id.
    const covered = await query<{ name: string }>(`
      select child.relname || '.' || ca.attname as name
      from pg_constraint con
      join pg_class child on child.oid = con.conrelid
      join lateral unnest(con.conkey, con.confkey) as key(child_att, parent_att) on true
      join pg_attribute ca on ca.attrelid = con.conrelid and ca.attnum = key.child_att
      where con.contype = 'f' and ca.attname <> 'workspace_id'
        and exists (
          select 1 from unnest(con.conkey, con.confkey) as w(child_att, parent_att)
          join pg_attribute a on a.attrelid = con.conrelid and a.attnum = w.child_att
          join pg_attribute b on b.attrelid = con.confrelid and b.attnum = w.parent_att
          where a.attname = 'workspace_id' and b.attname = 'workspace_id')`);

    const coveredNames = new Set(covered.map((r) => r.name));
    const uncovered = columns.map((r) => r.name).filter((name) => !coveredNames.has(name));
    // Exact match, so a stale exemption fails too.
    expect(uncovered.sort()).toEqual(Object.keys(EXEMPT_COLUMNS).sort());
  });

  it("ties every workspace_id to workspaces", async () => {
    const rows = await query<{ table: string }>(`
      select c.table_name as "table" from information_schema.columns c
      where c.table_schema = 'public' and c.column_name = 'workspace_id'
        and not exists (
          select 1 from pg_constraint con
          where con.contype = 'f' and con.conrelid = c.table_name::regclass
            and con.confrelid = 'workspaces'::regclass)`);
    expect(rows).toEqual([]);
  });

  it("keeps the raw-SQL SET NULL (col) keys", async () => {
    const rows = await query<{ name: string; def: string }>(
      `select conname as name, pg_get_constraintdef(oid) as def
       from pg_constraint where contype = 'f' and conname = any($1)`,
      [Object.keys(SET_NULL_COLUMN_FKS)],
    );
    const defs = Object.fromEntries(rows.map((r) => [r.name, r.def]));
    for (const [name, column] of Object.entries(SET_NULL_COLUMN_FKS)) {
      expect(defs[name], name).toContain(`ON DELETE SET NULL (${column})`);
    }
  });

  it.each(["deliverables_current_version_fk", "storyboards_current_version_fk", "canvases_current_publication_fk"])("keeps the deferred current-version key %s", async (name) => {
    const [row] = await query<{ def: string }>(
      `select pg_get_constraintdef(oid) as def from pg_constraint where conname = $1`,
      [name],
    );
    expect(row?.def).toContain("DEFERRABLE INITIALLY DEFERRED");
  });

  it("puts a UUID CHECK on the id of every table created from A4 on", async () => {
    const rows = await query<{ table: string }>(
      `select rel.relname as "table" from pg_constraint con
       join pg_class rel on rel.oid = con.conrelid
       where con.contype = 'c' and con.conname = rel.relname || '_id_uuid_check'
         and pg_get_constraintdef(con.oid) like '%~*%'`,
    );
    expect(rows.map((r) => r.table).sort()).toEqual([...D18_TABLES].sort());
  });

  describe("behaviour", () => {
    const insert = (table: string, row: Record<string, unknown>) => {
      const names = Object.keys(row);
      return query(
        `insert into ${table} (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
        Object.values(row),
      );
    };

    beforeAll(async () => {
      await insert("users", { id: "u1", name: "Priya Natarajan", email: "priya@starship.test" });
      for (const ws of ["a", "b"]) {
        await insert("workspaces", { id: ws, name: ws, slug: ws });
        await insert("projects", { id: `project-${ws}`, workspace_id: ws, name: "P" });
        await insert("workflow_statuses", {
          id: `status-${ws}`,
          workspace_id: ws,
          label: "Backlog",
          system_category: "backlog",
        });
      }
    });

    const task = (id: string, over: Record<string, unknown> = {}) =>
      insert("tasks", {
        id,
        workspace_id: "a",
        project_id: "project-a",
        status_id: "status-a",
        title: id,
        ...over,
      });

    it("rejects a parent from another workspace", async () => {
      await expect(task("t-project", { project_id: "project-b" })).rejects.toMatchObject({
        constraint: "tasks_ws_project_fk",
      });
      await expect(task("t-status", { status_id: "status-b" })).rejects.toMatchObject({
        constraint: "tasks_ws_status_fk",
      });
    });

    it("rejects a reply to a comment on another version", async () => {
      await insert("deliverables", {
        id: "asset-a",
        workspace_id: "a",
        project_id: "project-a",
        name: "Cut",
      });
      for (const n of [1, 2]) {
        await insert("versions", {
          id: `version-${n}`,
          workspace_id: "a",
          deliverable_id: "asset-a",
          version_number: n,
          original_key: `k${n}`,
          uploaded_by: "u1",
        });
      }
      const comment = {
        workspace_id: "a",
        author_user_id: "u1",
        body: JSON.stringify({ type: "doc" }),
        plain_text: "Trim the intro",
        audience: "internal",
      };
      await insert("comments", { ...comment, id: "c1", version_id: "version-1" });
      await expect(
        insert("comments", { ...comment, id: "c2", version_id: "version-2", parent_id: "c1" }),
      ).rejects.toMatchObject({ constraint: "comments_ws_parent_fk" });
      await insert("comments", {
        ...comment,
        id: "c3",
        version_id: "version-1",
        parent_id: "c1",
      });
    });

    it("keeps workspace_id when a referenced row is deleted with SET NULL", async () => {
      await task("t-linked");
      await insert("deliverables", {
        id: "asset-linked",
        workspace_id: "a",
        project_id: "project-a",
        task_id: "t-linked",
        name: "Linked",
      });
      await query("delete from tasks where id = 't-linked'");
      expect(
        await query("select workspace_id, task_id from deliverables where id = 'asset-linked'"),
      ).toEqual([{ workspace_id: "a", task_id: null }]);
    });

    it("still lets a project and then a workspace be deleted with their children", async () => {
      await task("t-cascade");
      // Tasks restrict their status, so the project goes before the workspace (as before 0008).
      await query("delete from projects where id = 'project-a'");
      await query("delete from workspaces where id = 'a'");
      expect(await query("select 1 from tasks where workspace_id = 'a'")).toEqual([]);
      expect(await query("select 1 from comments where workspace_id = 'a'")).toEqual([]);
    });
  });
});
