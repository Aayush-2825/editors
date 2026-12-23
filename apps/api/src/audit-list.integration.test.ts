/**
 * B8, the audit list: `GET /audit-logs` and `GET /activity`. Each entry says who
 * did what to what, and from what to what. Amounts are the owner's alone; free
 * text, payment references, addresses and the platform's people are nobody's here.
 */
import { randomUUID } from "node:crypto";
import { auditLogs, comments, createRepository, eq, projects, users, versions } from "@repo/db/testing";
import { SYSTEM_SOURCE, writeReviewAudit } from "@repo/commands";
import type { StorageClient } from "@repo/storage";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { guestCodes, handle, ownerPool } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { queriesOf } from "../test/queries.js";
import { as, ids, open, startReviewsHarnessWith, stopHarness, versionRow, world } from "../test/reviews-harness.js";

beforeAll(() => startReviewsHarnessWith({ presignGetObject: async () => "https://files.test/signed" } as unknown as StorageClient), 90_000);
afterAll(stopHarness);
beforeEach(async () => {
  await ownerPool().query("TRUNCATE audit_logs");
});

interface Entry {
  id: string;
  actorUserId: string | null;
  action: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  actor: { kind: string; id: string | null; name: string | null };
  target: { type: string; id: string; name: string | null; projectId: string | null; projectName: string | null; deliverableId: string | null; versionId: string | null };
  change: { from: unknown; to: unknown } | null;
}
type Viewer = "owner" | "pm";
const VIEWERS: Viewer[] = ["owner", "pm"];
const page = async (who: Viewer, query = "?limit=100") => {
  const response = await as(who, "GET", `/audit-logs${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return { body: response.body, ...(response.json() as { auditLogs: Entry[]; nextCursor: string | null }) };
};
const list = async (who: Viewer) => (await page(who)).auditLogs;
const activity = async (who: Viewer) => ((await as(who, "GET", "/activity")).json() as { activity: Entry[] }).activity;

const insert = async (row: Partial<typeof auditLogs.$inferInsert> & { action: string }) => {
  const id = randomUUID();
  await handle.db.insert(auditLogs).values({ id, workspaceId: "a", actorUserId: ids.pm, targetType: "workspace", targetId: "a", metadata: {}, ...row });
  return id;
};

/** Every action the code writes about a workspace, and one it does not. */
const ACTIONS = [
  "asset.download_authorized", "client.created", "comment.audience_changed", "comment.reopened", "comment.resolved",
  "deliverable.delivered", "deliverable.payable_editor_changed", "deliverable.planned", "deliverable.reopened", "guest.verified",
  "invitation.resent", "ledger.earning_accrued", "member.client_access_updated", "member.invitation_accepted", "member.invitation_canceled",
  "member.invited", "member.removed", "member.role_updated", "payout.ledger_adjusted", "payout.profile_updated", "payout.request_approved",
  "payout.request_submitted", "payout.settings_updated", "payout.tip_sent", "project.access_request_approved", "project.client_access_updated",
  "project.created", "project.deleted", "project.member_assigned", "project.updated", "project_container.created", "project_container.moved",
  "project_file.deleted", "project_file.renamed", "project_file.uploaded", "raw.assigned", "raw_folder.renamed", "review_request.cancelled",
  "review_request.completed", "review_request.created", "review_request.decided", "review_request.no_eligible_reviewers",
  "review_request.reviewer_ineligible", "review_request.reviewers_amended", "review_request.superseded", "script.converted_to_project",
  "script.reviewed", "share_link.created", "share_link.revoked", "share_link.updated", "share_link.url_copied", "task.created", "task.deleted",
  "task.moved", "task.updated", "upload.aborted", "upload.expired", "upload.rejected", "version.client_visibility_changed",
  "version.download_access_changed", "version.ready", "version.sent_to_client", "video.asset_archived", "video.asset_deleted",
  "video.asset_unarchived", "video.uploaded", "video.version_deleted", "workflow_status.created", "something.new",
];
const OWNERS_ONLY = [
  "billing.grace_extended", "billing.invoice_created", "billing.invoice_paid", "billing.invoice_voided", "billing.invoice_voided_stale",
  "billing.payment_duplicate", "billing.payment_mismatch", "billing.payment_recorded", "billing.storage_purchase_requested",
  "workspace.created", "workspace.grace_read_only", "workspace.past_due", "workspace.payment_recorded", "workspace.settings_updated",
  "workspace.setup_fee_recorded", "workspace.status_updated",
];

const AMOUNT = 98_765_432;
const TEXT = ["reason", "reference", "note", "body", "text", "plainText", "message", "comment", "rejectionReason", "eventId", "payoutMethod", "description"];
const NUMBERS = ["amountCents", "priceCents", "rateCents", "storagePricePerGbCents", "storageGb", "gigabytes", "actualBytes", "declaredBytes", "quotaBytes"];
const POISON = {
  ...Object.fromEntries(TEXT.map((key) => [key, "SECRET words"])),
  ...Object.fromEntries(NUMBERS.map((key) => [key, AMOUNT])),
  expected: { amountCents: AMOUNT },
  received: { amountCents: AMOUNT, note: "SECRET words" },
  before: { amountCents: AMOUNT, text: "SECRET words" },
  after: { amountCents: AMOUNT, text: "SECRET words" },
  request: { from: { text: "SECRET words" }, to: { amountCents: AMOUNT } },
};

describe("what an entry never says", () => {
  it("no free text, reference, address or browser to anyone, and no amount to a manager, whatever the row holds", async () => {
    for (const action of [...ACTIONS, ...OWNERS_ONLY]) {
      await insert({ action, metadata: POISON, ipAddress: "203.0.113.77", userAgent: "SECRET browser" });
    }
    for (const who of VIEWERS) {
      for (const url of ["/audit-logs?limit=100", "/activity"]) {
        const { body } = await as(who, "GET", url);
        expect(body, `${who} ${url}`).not.toMatch(/SECRET|203\.0\.113/);
        if (who === "pm") expect(body, url).not.toContain(String(AMOUNT));
      }
    }
    expect(new Set((await list("pm")).map((row) => row.action))).toEqual(new Set(ACTIONS));
    expect(new Set((await list("owner")).map((row) => row.action))).toEqual(new Set([...ACTIONS, ...OWNERS_ONLY]));
  });

  it("shows the owner what was billed and paid", async () => {
    await insert({ action: "billing.invoice_created", targetType: "invoice", targetId: "i", metadata: { amountCents: 4900, currency: "USD", provider: "manual" } });
    await insert({ action: "billing.payment_recorded", targetType: "invoice", targetId: "i", metadata: { method: "cash", reference: "SECRET" } });
    expect((await list("owner")).map((row) => row.metadata)).toEqual(
      expect.arrayContaining([{ amountCents: 4900, currency: "USD" }, { method: "cash" }]),
    );
  });

  it("never repeats what a comment says", async () => {
    const w = await world();
    const posted = await as("pm", "POST", `/videos/versions/${w.versionId}/comments`, { body: "The words of a comment", frame: 0, visibility: "client" });
    expect(posted.statusCode, posted.body).toBe(201);
    const [comment] = await handle.db.select().from(comments).where(eq(comments.versionId, w.versionId));
    expect((await as("pm", "POST", `/comments/${comment!.id}/resolve`, {})).statusCode).toBe(200);
    const { body, auditLogs: rows } = await page("owner");
    expect(body).not.toContain("The words of a comment");
    expect(rows.find((row) => row.action === "comment.resolved")).toMatchObject({
      actor: { kind: "member", id: ids.pm, name: "pm" },
      target: { type: "comment", id: comment!.id, name: "Hero", versionId: w.versionId, deliverableId: w.deliverableId, projectId: "project-a" },
    });
  });

  it("tells a manager nothing of another workspace, even when a row names its things", async () => {
    await insert({ action: "project.updated", targetType: "project", targetId: "project-b", metadata: { projectId: "project-b" } });
    const { body, auditLogs: rows } = await page("pm");
    expect(body).not.toContain("Borealis");
    expect(rows[0]!.target).toMatchObject({ id: "project-b", name: null, projectName: null });
  });
});

describe("who did it", () => {
  it("names a member, a former one, and never the platform's people", async () => {
    const [stranger, admin] = [randomUUID(), randomUUID()];
    await handle.db.insert(users).values([
      { id: stranger, name: "Former Fay", email: `${stranger}@x.test`, emailVerified: true },
      { id: admin, name: "Platform Pat", email: `${admin}@x.test`, emailVerified: true, isPlatformAdmin: true },
    ]);
    await insert({ action: "project.updated", actorUserId: stranger });
    await insert({ action: "workspace.status_updated", actorUserId: admin });
    // Of a console command, also when the admin happens to be in the team.
    await insert({ action: "workspace.setup_fee_recorded", actorUserId: ids.pm });
    const { body, auditLogs: rows } = await page("owner");
    const of = (action: string) => rows.find((row) => row.action === action)!;
    expect(of("project.updated").actor).toEqual({ kind: "member", id: stranger, name: "Former Fay" });
    for (const action of ["workspace.status_updated", "workspace.setup_fee_recorded"]) {
      expect(of(action)).toMatchObject({ actorUserId: null, actor: { kind: "platform", id: null, name: null } });
    }
    expect(body).not.toMatch(/Platform Pat/);
    expect(body).not.toContain(admin);
  });

  it("names the system where no person acted, by its reason", async () => {
    await writeReviewAudit(createRepository(handle.db).systemScope("a", "test"), SYSTEM_SOURCE("version_ready"), {
      action: "version.ready",
      targetType: "version",
      targetId: "version-a",
    });
    const [stored] = await handle.db.select().from(auditLogs);
    expect(stored).toMatchObject({ actorUserId: null, metadata: { actor: { kind: "system", id: "version_ready" } } });
    expect((await list("pm"))[0]!.actor).toEqual({ kind: "system", id: "version_ready", name: null });
  });

  it("names a guest who decided and who downloaded", async () => {
    const w = await world();
    await handle.db.update(versions).set({ reviewStatus: "internal_approved", clientDownloadEnabled: true, originalKey: `workspaces/a/uploads/${w.versionId}/original` }).where(eq(versions.id, w.versionId));
    const requestId = await open(w, "pm", { stage: "client", isFinal: true, reviewers: [{ guestEmail: "gina@client.test" }] });
    const { token } = await makeLink({ deliverableId: w.deliverableId, canApprove: true, canDownload: true });
    const browser = new Browser();
    await browser.enter(token, { name: "Gina", email: "gina@client.test" });
    await browser.send("POST", `/api/v1/share/${token}/verification`, {});
    await browser.send("POST", `/api/v1/share/${token}/verification/confirm`, { code: guestCodes.at(-1)!.code });
    const decided = await browser.send("POST", `/api/v1/share/${token}/review-requests/${requestId}/decisions`, { decision: "approve" }, { "idempotency-key": randomUUID() });
    expect(decided.statusCode, decided.body).toBe(201);
    const download = await browser.send("GET", `/api/v1/share/${token}/versions/${w.versionId}/download`);
    expect(download.statusCode, download.body).toBe(200);
    const rows = await list("pm");
    for (const action of ["guest.verified", "review_request.decided", "review_request.completed", "asset.download_authorized"]) {
      expect(rows.find((row) => row.action === action), action).toMatchObject({ actorUserId: null, actor: { kind: "guest", name: "Gina" } });
    }
    expect((await handle.db.select().from(auditLogs)).filter((row) => !row.actorUserId && !row.metadata.actor)).toEqual([]);
  });
});

describe("what it was done to, and what changed", () => {
  it("a decision names the video, its project and the status before and after", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { stage: "internal", reviewers: [{ userId: ids.owner }] });
    expect((await as("owner", "POST", `/review-requests/${requestId}/decisions`, { decision: "approve" })).statusCode).toBe(201);
    expect((await versionRow(w.versionId)).reviewStatus).toBe("internal_approved");
    const rows = await list("pm");
    const [project] = await handle.db.select().from(projects).where(eq(projects.id, "project-a"));
    const target = {
      type: "review_request", id: requestId, name: "Hero", projectId: "project-a", projectName: project!.name, deliverableId: w.deliverableId, versionId: w.versionId,
    };
    expect(rows.find((row) => row.action === "review_request.decided")).toMatchObject({
      actor: { kind: "member", id: ids.owner }, target, change: { from: "in_review", to: "internal_approved" }, metadata: { decision: "approve" },
    });
    expect(rows.find((row) => row.action === "review_request.created")).toMatchObject({ target, change: { from: "draft", to: "in_review" } });
    const moved = rows.filter((row) => row.action === "task.moved");
    expect(moved.length).toBeGreaterThan(0);
    for (const row of moved) expect(row.change).toEqual({ from: expect.any(String), to: expect.any(String) });
  });

  it("a decision that leaves the request open says so: nothing changed yet", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { stage: "internal", rule: "all", reviewers: [{ userId: ids.owner }, { userId: ids.pm }] });
    await as("owner", "POST", `/review-requests/${requestId}/decisions`, { decision: "approve" });
    expect((await list("pm")).find((row) => row.action === "review_request.decided")!.change).toEqual({ from: "in_review", to: "in_review" });
  });

  it("a role change, a rename and a thing that is gone", async () => {
    expect((await as("owner", "PATCH", "/members/m-gone/role", { role: "scriptwriter" })).statusCode).toBe(200);
    expect((await as("owner", "DELETE", "/members/m-gone2")).statusCode).toBe(200);
    await insert({ action: "project_file.renamed", targetType: "project_file", targetId: "nowhere", metadata: { projectId: "project-a", from: "a.mov", to: "b.mov" } });
    await insert({ action: "project.deleted", targetType: "project", targetId: "nowhere", metadata: { name: "Old film" } });
    const rows = await list("pm");
    expect(rows.find((row) => row.action === "member.role_updated")).toMatchObject({
      target: { type: "member", id: "m-gone", name: "gone" }, change: { from: "project_manager", to: "scriptwriter" },
    });
    expect(rows.find((row) => row.action === "member.removed")!.target).toMatchObject({ id: "m-gone2", name: "gone2" });
    expect(rows.find((row) => row.action === "project_file.renamed")).toMatchObject({ target: { projectId: "project-a" }, change: { from: "a.mov", to: "b.mov" } });
    expect(rows.find((row) => row.action === "project.deleted")!.target).toMatchObject({ id: "nowhere", name: "Old film" });
  });
});

describe("the pages", () => {
  it("follow one another by cursor, each row once, through rows of one moment; offset still works", async () => {
    const at = new Date("2026-01-01T00:00:00Z");
    const made: string[] = [];
    for (let n = 0; n < 7; n++) made.push(await insert({ action: "project.updated", createdAt: at }));
    // Not a manager's: it must not shorten their page.
    for (let n = 0; n < 5; n++) await insert({ action: "billing.invoice_created", createdAt: new Date("2026-01-02T00:00:00Z") });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const next: Awaited<ReturnType<typeof page>> = await page("pm", `?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      if (next.nextCursor) expect(next.auditLogs).toHaveLength(3);
      seen.push(...next.auditLogs.map((row) => row.id));
      cursor = next.nextCursor;
    } while (cursor);
    expect(seen.sort()).toEqual(made.sort());
    expect((await page("pm", "?limit=3&offset=6")).auditLogs).toHaveLength(1);
    expect((await as("pm", "GET", "/audit-logs?cursor=nonsense")).statusCode).toBe(400);
  });

  it("the activity list says the same of each row", async () => {
    const w = await world();
    await open(w, "pm", { stage: "internal", reviewers: [{ userId: ids.owner }] });
    await insert({ action: "billing.invoice_created" });
    for (const who of VIEWERS) expect(await activity(who)).toEqual(await list(who));
    expect((await activity("pm")).some((row) => row.action.startsWith("billing."))).toBe(false);
  });

  it("1 or 50 entries take the same number of queries", async () => {
    const w = await world();
    const add = async (count: number) => {
      for (let n = 0; n < count; n++) {
        await insert({ action: "version.ready", targetType: "version", targetId: w.versionId, metadata: {} });
        await insert({ action: "guest.verified", actorUserId: null, targetType: "guest", targetId: `g-${n}` });
      }
    };
    const count = (rows: number) => queriesOf(async () => expect((await page("pm")).auditLogs).toHaveLength(rows));
    await ownerPool().query("TRUNCATE audit_logs");
    await add(1);
    const one = await count(2);
    await add(49);
    expect(one).toBeGreaterThan(0);
    expect(await count(100)).toBe(one);
  });

  it("is refused to everyone but owners and managers", async () => {
    for (const who of ["editor", "writer", "client"] as const) {
      for (const url of ["/audit-logs", "/activity"]) expect((await as(who, "GET", url)).statusCode, `${who} ${url}`).toBe(403);
    }
  });
});

