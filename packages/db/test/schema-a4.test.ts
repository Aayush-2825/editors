import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTempDatabase } from "./temp-database.js";

/**
 * A4.1 constraints (ARCHITECTURE §7.2, §7.2b, D10, D18): review history, guest
 * identities, upload sessions and project files, exercised with raw SQL so the
 * database itself is what is tested.
 */
let database: Awaited<ReturnType<typeof createTempDatabase>>;

const query = async <Row extends object>(text: string, values: unknown[] = []) =>
  (await database.handle.pool.query<Row>(text, values)).rows;

const insert = (table: string, row: Record<string, unknown>) => {
  const names = Object.keys(row);
  return query(
    `insert into ${table} (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
};

const FK_VIOLATION = { code: "23503" };

/** Workspace with a project, two deliverables (v1, v2 on the first; x1 on the second). */
async function seedWorkspace(ws: string) {
  await insert("workspaces", { id: ws, name: ws, slug: ws });
  await insert("projects", { id: `${ws}-p`, workspace_id: ws, name: "Spring Launch" });
  await insert("projects", { id: `${ws}-p2`, workspace_id: ws, name: "Other" });
  for (const asset of ["d1", "d2"]) {
    await insert("deliverables", {
      id: `${ws}-${asset}`,
      workspace_id: ws,
      project_id: `${ws}-p`,
      name: asset,
    });
  }
  const versions: [string, string, number][] = [
    ["v1", "d1", 1],
    ["v2", "d1", 2],
    ["x1", "d2", 1],
  ];
  for (const [id, asset, n] of versions) {
    await insert("versions", {
      id: `${ws}-${id}`,
      workspace_id: ws,
      deliverable_id: `${ws}-${asset}`,
      version_number: n,
      original_key: `${ws}/${id}`,
      uploaded_by: "pm",
    });
  }
}

const request = (ws: string, over: Record<string, unknown> = {}) => {
  const id = randomUUID();
  return {
    id,
    run: () =>
      insert("review_requests", {
        id,
        workspace_id: ws,
        project_id: `${ws}-p`,
        deliverable_id: `${ws}-d1`,
        version_id: `${ws}-v1`,
        stage: "internal",
        status: "approved",
        status_before: "draft",
        requested_by: "pm",
        ...over,
      }),
  };
};

const reviewer = (ws: string, requestId: string, over: Record<string, unknown> = {}) => {
  const id = randomUUID();
  return {
    id,
    run: () =>
      insert("review_request_reviewers", {
        id,
        workspace_id: ws,
        request_id: requestId,
        user_id: "client",
        ...over,
      }),
  };
};

beforeAll(async () => {
  database = await createTempDatabase("a4");
  await insert("users", { id: "pm", name: "Daniel Reyes", email: "daniel@starship.test" });
  await insert("users", { id: "client", name: "Sofia Marchetti", email: "sofia@starship.test" });
  await seedWorkspace("a");
  await seedWorkspace("b");
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

describe("review_requests", () => {
  it("refuses an id that is not a UUID (D18)", async () => {
    await expect(
      insert("review_requests", {
        id: "not-a-uuid",
        workspace_id: "a",
        project_id: "a-p",
        deliverable_id: "a-d1",
        version_id: "a-v1",
        stage: "internal",
        status_before: "draft",
        requested_by: "pm",
      }),
    ).rejects.toMatchObject({ constraint: "review_requests_id_uuid_check" });
  });

  it("allows one open request per version", async () => {
    await request("a", { version_id: "a-v2", status: "open" }).run();
    await expect(
      request("a", { version_id: "a-v2", status: "open" }).run(),
    ).rejects.toMatchObject({ constraint: "rr_one_open_per_version" });
    await request("a", { version_id: "a-v2", status: "cancelled" }).run();
  });

  it("restores only draft or internal_approved on cancel", async () => {
    await request("a", { status_before: "internal_approved" }).run();
    await expect(request("a", { status_before: "in_review" }).run()).rejects.toMatchObject({
      constraint: "review_requests_status_before_check",
    });
  });

  it("requires the version to belong to the deliverable", async () => {
    await expect(request("a", { deliverable_id: "a-d2" }).run()).rejects.toMatchObject({
      constraint: "rr_version_consistent",
    });
  });

  it("requires the deliverable to belong to the project", async () => {
    await expect(request("a", { project_id: "a-p2" }).run()).rejects.toMatchObject({
      constraint: "rr_deliverable_project_consistent",
    });
  });

  it("rejects a version from another workspace", async () => {
    await expect(
      request("b", { project_id: "b-p", deliverable_id: "b-d1", version_id: "a-v1" }).run(),
    ).rejects.toMatchObject(FK_VIOLATION);
  });

  it("keeps history: a reviewed version cannot be deleted", async () => {
    await expect(query("delete from versions where id = 'a-v1'")).rejects.toMatchObject({
      constraint: "rr_version_consistent",
    });
  });
});

describe("reviewers and decisions", () => {
  let requestId: string;

  beforeAll(async () => {
    const created = request("a", { version_id: "a-x1", deliverable_id: "a-d2" });
    await created.run();
    requestId = created.id;
  });

  it("needs exactly one of user_id and guest_email", async () => {
    await expect(
      reviewer("a", requestId, { user_id: null }).run(),
    ).rejects.toMatchObject({ constraint: "rrr_one_identity" });
    await expect(
      reviewer("a", requestId, { guest_email: "chef@nimbus.test" }).run(),
    ).rejects.toMatchObject({ constraint: "rrr_one_identity" });
  });

  it("stores guest emails lowercased and seats each identity once", async () => {
    await expect(
      reviewer("a", requestId, { user_id: null, guest_email: "Chef@Nimbus.test" }).run(),
    ).rejects.toMatchObject({ constraint: "rrr_guest_email_lower" });
    await reviewer("a", requestId, { user_id: null, guest_email: "chef@nimbus.test" }).run();
    await expect(
      reviewer("a", requestId, { user_id: null, guest_email: "chef@nimbus.test" }).run(),
    ).rejects.toMatchObject({ constraint: "rrr_guest" });
    await reviewer("a", requestId).run();
    await expect(reviewer("a", requestId).run()).rejects.toMatchObject({ constraint: "rrr_user" });
  });

  it("records one decision per reviewer seat, on its own request", async () => {
    const seat = reviewer("a", requestId, { user_id: "pm" });
    await seat.run();
    const decision = (over: Record<string, unknown> = {}) =>
      insert("review_decisions", {
        id: randomUUID(),
        workspace_id: "a",
        request_id: requestId,
        reviewer_id: seat.id,
        decision: "approve",
        decided_by_kind: "member",
        decided_by_id: "pm",
        ...over,
      });
    await decision();
    await expect(decision()).rejects.toMatchObject({ constraint: "rd_once" });

    const other = request("a", { version_id: "a-v2", status: "superseded" });
    await other.run();
    await expect(decision({ request_id: other.id })).rejects.toMatchObject({
      constraint: "rd_reviewer_fk",
    });
    await expect(decision({ decision: "maybe" })).rejects.toMatchObject({
      constraint: "rd_decision_check",
    });
  });
});

describe("deliverables.current_version_id", () => {
  const inTransaction = async (statements: [string, unknown[]][]) => {
    const client = await database.handle.pool.connect();
    try {
      await client.query("begin");
      for (const [text, values] of statements) await client.query(text, values);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  const newDeliverable = (asset: string, currentVersion: string) =>
    [
      `insert into deliverables (id, workspace_id, project_id, name, current_version_id)
       values ($1, 'a', 'a-p', $1, $2)`,
      [asset, currentVersion],
    ] as [string, unknown[]];

  const newVersion = (id: string, asset: string) =>
    [
      `insert into versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by)
       values ($1, 'a', $2, 1, $1, 'pm')`,
      [id, asset],
    ] as [string, unknown[]];

  it("accepts a deliverable and its first version in one transaction (deferred)", async () => {
    await inTransaction([newDeliverable("a-d3", "a-d3-v1"), newVersion("a-d3-v1", "a-d3")]);
    const [row] = await query<{ current: string }>(
      "select current_version_id as current from deliverables where id = 'a-d3'",
    );
    expect(row?.current).toBe("a-d3-v1");
  });

  it("refuses a current version of another deliverable at commit", async () => {
    await expect(inTransaction([newDeliverable("a-d4", "a-v1")])).rejects.toMatchObject({
      constraint: "deliverables_current_version_fk",
    });
  });
});

describe("guest identities and comments", () => {
  const linkId = "a-link";
  let guestId: string;

  beforeAll(async () => {
    await insert("share_links", {
      id: linkId,
      workspace_id: "a",
      token_hash: "hash-a",
      scope_type: "deliverable",
      deliverable_id: "a-d1",
    });
    guestId = randomUUID();
    await insert("guest_identities", {
      id: guestId,
      workspace_id: "a",
      share_link_id: linkId,
      email: "chef@nimbus.test",
      display_name: "Chef",
    });
  });

  it("defaults new links to active and not approving", async () => {
    const [row] = await query<{ status: string; can_approve: boolean }>(
      "select status, can_approve from share_links where id = $1",
      [linkId],
    );
    expect(row).toEqual({ status: "active", can_approve: false });
  });

  it("keeps one identity per email per link, lowercased", async () => {
    const guest = (email: string) =>
      insert("guest_identities", {
        id: randomUUID(),
        workspace_id: "a",
        share_link_id: linkId,
        email,
        display_name: "Chef",
      });
    await expect(guest("chef@nimbus.test")).rejects.toMatchObject({
      constraint: "guest_identities_link_email_uidx",
    });
    await expect(guest("Sous@Nimbus.test")).rejects.toMatchObject({
      constraint: "guest_identities_email_lower",
    });
  });

  it("ties a guest comment to an identity in the same workspace", async () => {
    const comment = (ws: string, version: string) =>
      insert("comments", {
        id: randomUUID(),
        workspace_id: ws,
        version_id: version,
        body: JSON.stringify({ type: "doc" }),
        plain_text: "Logo is too small",
        audience: "client",
        guest_identity_id: guestId,
        guest_name: "Chef",
      });
    await comment("a", "a-v1");
    await expect(comment("b", "b-v1")).rejects.toMatchObject({
      constraint: "comments_ws_guest_identity_fk",
    });
  });
});

describe("upload sessions", () => {
  const reservation = "a-res";
  const unusedReservation = "a-res-unused";

  beforeAll(async () => {
    for (const id of [reservation, unusedReservation]) {
      await insert("upload_reservations", {
        id,
        workspace_id: "a",
        deliverable_id: "a-d1",
        version_id: "a-v2",
        upload_id: `mpu-${id}`,
        object_key: `a/${id}`,
        reserved_bytes: 1_000,
        expires_at: new Date(Date.now() + 3_600_000),
      });
    }
  });

  const session = (over: Record<string, unknown> = {}) =>
    insert("upload_sessions", {
      id: randomUUID(),
      workspace_id: "a",
      user_id: "pm",
      intent: "new_version",
      target_deliverable_id: "a-d1",
      project_id: "a-p",
      object_key: "a/v3",
      s3_upload_id: "mpu-1",
      size_bytes: 1_000,
      file_name: "cut.mp4",
      content_type: "video/mp4",
      part_size_bytes: 33_554_432,
      reservation_id: reservation,
      expires_at: new Date(Date.now() + 3_600_000),
      ...over,
    });

  it("holds exactly one reservation per session", async () => {
    await session();
    await expect(session()).rejects.toMatchObject({
      constraint: "upload_sessions_reservation_key",
    });
  });

  it("rejects a reservation from another workspace", async () => {
    await expect(
      session({
        workspace_id: "b",
        project_id: "b-p",
        target_deliverable_id: "b-d1",
        reservation_id: unusedReservation,
      }),
    ).rejects.toMatchObject(FK_VIOLATION);
  });
});

describe("project files and ledger references", () => {
  it("clears task_id but keeps the file when its task is deleted", async () => {
    await insert("workflow_statuses", {
      id: "a-backlog",
      workspace_id: "a",
      label: "Backlog",
      system_category: "backlog",
    });
    await insert("tasks", {
      id: "a-task",
      workspace_id: "a",
      project_id: "a-p",
      status_id: "a-backlog",
      title: "Hero film 60s",
    });
    const id = randomUUID();
    const file = {
      workspace_id: "a",
      project_id: "a-p",
      task_id: "a-task",
      name: "Brand guide.pdf",
      kind: "reference",
      mime_type: "application/pdf",
      size_bytes: 2_048,
      object_key: "a/files/brand-guide.pdf",
      uploaded_by: "pm",
    };
    await insert("project_files", { id, ...file });
    await expect(
      insert("project_files", { ...file, id: randomUUID(), kind: "edit" }),
    ).rejects.toMatchObject({ constraint: "project_files_kind_check" });

    await query("delete from tasks where id = 'a-task'");
    expect(
      await query("select workspace_id, task_id from project_files where id = $1", [id]),
    ).toEqual([{ workspace_id: "a", task_id: null }]);
  });

  it("refuses to delete a deliverable the ledger points at (Invariant 14)", async () => {
    await insert("deliverables", {
      id: "a-d5",
      workspace_id: "a",
      project_id: "a-p",
      name: "Reel 1 – 9:16",
    });
    await insert("editor_ledger_entries", {
      id: "a-earning",
      workspace_id: "a",
      editor_user_id: "pm",
      deliverable_id: "a-d5",
      entry_type: "adjustment",
      amount_cents: 500,
      note: "Rush fee",
    });
    await expect(query("delete from deliverables where id = 'a-d5'")).rejects.toMatchObject({
      constraint: "editor_ledger_entries_ws_deliverable_fk",
    });
  });
});

describe("tenant removal", () => {
  it("still deletes a workspace together with its review history", async () => {
    const created = request("b", { project_id: "b-p", deliverable_id: "b-d1", version_id: "b-v1" });
    await created.run();
    const seat = reviewer("b", created.id);
    await seat.run();
    await insert("review_decisions", {
      id: randomUUID(),
      workspace_id: "b",
      request_id: created.id,
      reviewer_id: seat.id,
      decision: "request_changes",
      decided_by_kind: "client",
      decided_by_id: "client",
    });
    await query("delete from workspaces where id = 'b'");
    expect(await query("select 1 from review_requests where workspace_id = 'b'")).toEqual([]);
    expect(await query("select 1 from review_decisions where workspace_id = 'b'")).toEqual([]);
  });
});
