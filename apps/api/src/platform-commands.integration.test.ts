/**
 * B7b: what a platform admin does to an invoice, the setup fee and the owner's
 * invitation. Each command is audited in its transaction, runs once per key, and
 * the workspace learns of it without the admin's own notes.
 */
import {
  and,
  auditLogs,
  DEFAULT_PLAN_CONFIG,
  eq,
  invitations,
  notifications,
  outboxEvents,
  users,
  workspaceInvoices,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { runGraceCheck as hourlyCheck } from "@repo/commands";
import { createRepository } from "@repo/db";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runInbox } from "../test/consume.js";
import { app, asOwnerA, cookie, handle, signedWebhook, startHarnessWith, stopHarness } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";

type Mail = { to: string; url?: string; type: string };
let mails: Mail[] = [];
beforeAll(
  () => startHarnessWith(undefined, undefined, undefined, { sendEmail: async (mail) => void mails.push(mail as Mail) }),
  60_000,
);
afterAll(stopHarness);

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY);
const WORKSPACE_A = { table: "workspaces", id: "a", lock: "FOR NO KEY UPDATE" } as const;
const REFERENCE = "UTR-REFERENCE-7781";
const REASON = "Raised twice by mistake";

const setAdmin = (isPlatformAdmin: boolean) =>
  handle.db.update(users).set({ isPlatformAdmin }).where(eq(users.email, "maya@starship.test"));
const setWorkspace = (set: Partial<typeof workspaces.$inferInsert>) =>
  handle.db.update(workspaces).set(set).where(eq(workspaces.id, "a"));
const workspaceA = async () => (await handle.db.select().from(workspaces).where(eq(workspaces.id, "a")))[0]!;
const invoice = async (id: string) => (await handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, id)))[0]!;
const add = async (set: Partial<typeof workspaceInvoices.$inferInsert> = {}) => {
  const id = randomUUID();
  await handle.db.insert(workspaceInvoices).values({ id, workspaceId: "a", amountCents: 9900, currency: "INR", dueAt: at(-1), ...set });
  return id;
};
const audits = (action: string, targetId: string) =>
  handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, action), eq(auditLogs.targetId, targetId)));

const command = (path: string, payload: object, { key = randomUUID() as string | null, workspace = "a" } = {}) =>
  app.inject({
    method: "POST",
    url: `/api/v1/platform/workspaces/${workspace}/${path}`,
    headers: { cookie, ...(key ? { "idempotency-key": key } : {}) },
    payload,
  });
const record = (id: string, over: object = {}, options = {}) =>
  command(`billing/invoices/${id}/record-payment`, { method: "bank_transfer", reference: REFERENCE, ...over }, options);
const voidIt = (id: string, options = {}) => command(`billing/invoices/${id}/void`, { reason: REASON }, options);
const extend = (id: string, until = at(30), options = {}) =>
  command(`billing/invoices/${id}/extend-grace`, { until: until.toISOString() }, options);
const pay = (invoiceId: string) =>
  signedWebhook("manual", { eventId: `evt-${randomUUID()}`, eventType: "invoice.paid", workspaceId: "a", invoiceId, amountCents: 9900, currency: "INR" });
const answer = (response: { statusCode: number; json: () => unknown }) => [response.statusCode, (response.json() as { code?: string }).code];
const titles = async (invoiceId: string) => {
  await handle.db.delete(notifications).where(eq(notifications.workspaceId, "a"));
  await runInbox(handle, [invoiceId]);
  return (await handle.db.select().from(notifications).where(eq(notifications.workspaceId, "a"))).map((row) => row.title);
};

beforeEach(async () => {
  mails = [];
  await setAdmin(true);
  await handle.db.delete(workspaceInvoices).where(eq(workspaceInvoices.workspaceId, "a"));
  await setWorkspace({ status: "active", lockSource: null, setupFeeStatus: "pending", planConfig: { ...DEFAULT_PLAN_CONFIG, priceCents: 9900 } });
});

describe("who may, and on what", () => {
  const COMMANDS = (id: string): [string, object][] => [
    [`billing/invoices/${id}/record-payment`, { method: "cash" }],
    [`billing/invoices/${id}/void`, { reason: "x" }],
    [`billing/invoices/${id}/extend-grace`, { until: at(30).toISOString() }],
    ["setup-fee", { status: "paid", expectedRowVersion: 0 }],
    ["owner-invitation/resend", {}],
  ];

  it("nobody but a platform admin", async () => {
    const id = await add();
    await setAdmin(false);
    for (const [path, body] of COMMANDS(id)) expect([path, (await command(path, body)).statusCode]).toEqual([path, 403]);
    expect(await invoice(id)).toMatchObject({ status: "open", graceUntil: null });
  });

  it("only with a key, and only in a workspace that exists", async () => {
    const id = await add();
    for (const [path, body] of COMMANDS(id)) {
      expect([path, ...answer(await command(path, body, { key: null }))]).toEqual([path, 400, "IDEMPOTENCY_KEY_REQUIRED"]);
      expect([path, ...answer(await command(path, body, { workspace: "missing" }))]).toEqual([path, 404, "WORKSPACE_NOT_FOUND"]);
    }
    expect(await invoice(id)).toMatchObject({ status: "open" });
  });

  it("never another workspace's invoice", async () => {
    const before = await invoice("invoice-b");
    for (const [path, body] of COMMANDS("invoice-b").slice(0, 3)) {
      expect([path, ...answer(await command(path, body))]).toEqual([path, 404, "INVOICE_NOT_FOUND"]);
    }
    expect(await invoice("invoice-b")).toEqual(before);
  });
});

describe("record a payment", () => {
  it("runs the code of a provider's payment: space once, the overdue lock lifted, method and reference kept", async () => {
    const [plan, storage] = [await add({ status: "overdue", dueAt: at(-9) }), await add({ kind: "storage", storageGb: 2 })];
    await setWorkspace({ status: "read_only", lockSource: "overdue" });
    const quota = (await workspaceA()).planConfig.storageQuotaBytes;
    const paidAt = at(-2).toISOString();
    const key = randomUUID();
    const first = await record(storage, { paidAt }, { key });
    expect(first.statusCode, first.body).toBe(200);
    const replay = await record(storage, { paidAt }, { key });
    expect([replay.statusCode, replay.json()]).toEqual([200, first.json()]);
    expect((await workspaceA()).planConfig.storageQuotaBytes).toBe(quota + 2_000_000_000);
    expect(await workspaceA()).toMatchObject({ status: "read_only" });

    const response = await record(plan, { method: "cash", reference: undefined });
    expect(response.statusCode, response.body).toBe(200);
    const now = await workspaceA();
    expect(now).toMatchObject({ status: "active", lockSource: null });
    expect(response.json()).toMatchObject({ workspace: { id: "a", status: "active", rowVersion: now.rowVersion }, invoice: { id: plan, status: "paid", paymentMethod: "cash" } });

    const row = await invoice(storage);
    expect(row).toMatchObject({ status: "paid", paymentMethod: "bank_transfer", paymentReference: REFERENCE });
    expect(row.paidAt!.toISOString()).toBe(paidAt);
    const [audit, ...more] = await audits("billing.payment_recorded", storage);
    expect(more).toEqual([]);
    expect(audit).toMatchObject({ actorUserId: row.recordedById, metadata: { method: "bank_transfer", reference: REFERENCE, amountCents: 9900, currency: "INR" } });
    expect(audit!.actorUserId).not.toBeNull();
    expect(await titles(plan)).toEqual(["Payment confirmed — workspace access restored"]);
  });

  it("a provider's payment is kept as one", async () => {
    const id = await add();
    expect((await pay(id)).statusCode).toBe(200);
    expect(await invoice(id)).toMatchObject({ status: "paid", paymentMethod: "provider", paymentReference: null, recordedById: null });
  });

  it("money that comes twice is noted, and changes nothing", async () => {
    const id = await add({ kind: "storage", storageGb: 2 });
    expect((await record(id)).statusCode).toBe(200);
    const [before, quota] = [await invoice(id), (await workspaceA()).planConfig.storageQuotaBytes];
    expect((await pay(id)).statusCode).toBe(200);
    expect(await invoice(id)).toEqual(before);
    expect((await workspaceA()).planConfig.storageQuotaBytes).toBe(quota);
    expect(await audits("billing.payment_duplicate", id)).toMatchObject([{ actorUserId: null, metadata: { amountCents: 9900, currency: "INR", paidBy: "bank_transfer" } }]);
  });

  it("never lifts a platform admin's lock", async () => {
    const id = await add({ status: "overdue" });
    await setWorkspace({ status: "read_only", lockSource: "admin" });
    expect((await record(id)).statusCode).toBe(200);
    expect(await workspaceA()).toMatchObject({ status: "read_only", lockSource: "admin" });
  });

  it("not for a paid or void invoice, a payment yet to come, or the provider's own method", async () => {
    const [paid, gone, open] = [await add({ status: "paid" }), await add({ status: "void", voidedAt: at(0) }), await add()];
    expect(answer(await record(paid))).toEqual([409, "INVOICE_NOT_PAYABLE"]);
    expect(answer(await record(gone))).toEqual([409, "INVOICE_NOT_PAYABLE"]);
    expect((await record(open, { paidAt: at(1).toISOString() })).statusCode).toBe(400);
    expect((await record(open, { method: "provider" })).statusCode).toBe(400);
    expect((await record(open, { reference: "x".repeat(161) })).statusCode).toBe(400);
    expect(await invoice(open)).toMatchObject({ status: "open" });
  });
});

describe("void an invoice", () => {
  it("open or overdue, with its date and reason; the owners are told, without the reason", async () => {
    for (const status of ["open", "overdue"] as const) {
      const id = await add({ status });
      const response = await voidIt(id);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ workspace: { id: "a" }, invoice: { id, status: "void" } });
      const row = await invoice(id);
      expect(row).toMatchObject({ status: "void", voidReason: REASON });
      expect(row.voidedAt).not.toBeNull();
      expect(await audits("billing.invoice_voided", id)).toMatchObject([{ metadata: { reason: REASON, previousStatus: status } }]);
      expect(await titles(id)).toEqual(["Invoice cancelled"]);
      const [notice] = await handle.db.select().from(notifications).where(eq(notifications.workspaceId, "a"));
      expect(notice!.body).not.toContain(REASON);
    }
  });

  it("not a paid one, nor one that is void already", async () => {
    const [paid, gone] = [await add({ status: "paid" }), await add({ status: "void", voidedAt: at(-1), voidReason: "first" })];
    expect(answer(await voidIt(paid))).toEqual([409, "INVOICE_NOT_VOIDABLE"]);
    expect(answer(await voidIt(gone))).toEqual([409, "INVOICE_NOT_VOIDABLE"]);
    expect(await invoice(gone)).toMatchObject({ voidReason: "first" });
  });
});

describe("extend the grace of an invoice", () => {
  const locked = async () => {
    await hourlyCheck(createRepository(handle.db).systemScope("a", "test"), { actorUserId: null });
    return (await workspaceA()).status === "read_only";
  };

  it("keeps the workspace writable until that day, and tells the owners", async () => {
    const id = await add({ status: "overdue", dueAt: at(-9) });
    await setWorkspace({ status: "past_due" });
    const until = at(20);
    const response = await extend(id, until);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ workspace: { id: "a", status: "past_due" }, invoice: { id, graceUntil: until.toISOString() } });
    expect(await locked()).toBe(false);
    expect(await audits("billing.grace_extended", id)).toMatchObject([{ metadata: { until: until.toISOString() } }]);
    expect(await titles(id)).toEqual(["More time to pay"]);
    await handle.db.update(workspaceInvoices).set({ graceUntil: at(-0.01) }).where(eq(workspaceInvoices.id, id));
    expect(await locked()).toBe(true);
  });

  it("by at most 60 days from now, and only to a later day than it has", async () => {
    const id = await add({ dueAt: at(-1) });
    expect((await extend(id, at(60.01))).statusCode).toBe(400);
    expect(answer(await extend(id, at(5.9)))).toEqual([400, "GRACE_NOT_LATER"]);
    expect((await extend(id, at(59.9))).statusCode).toBe(200);
    expect(answer(await extend(id, at(30)))).toEqual([400, "GRACE_NOT_LATER"]);
  });

  it("never to a day that is past, though it is later than the one it had", async () => {
    const id = await add({ status: "overdue", dueAt: at(-9) });
    expect(answer(await extend(id, at(-1)))).toEqual([400, "GRACE_NOT_LATER"]);
    expect(await invoice(id)).toMatchObject({ graceUntil: null });
  });

  it("opens no workspace that is locked, and does not say it did", async () => {
    const id = await add({ status: "overdue", dueAt: at(-9) });
    await setWorkspace({ status: "read_only", lockSource: "overdue" });
    expect((await extend(id)).statusCode).toBe(200);
    expect(await workspaceA()).toMatchObject({ status: "read_only", lockSource: "overdue" });
    expect(await titles(id)).toEqual(["More time to pay"]);
    const [notice] = await handle.db.select().from(notifications).where(eq(notifications.workspaceId, "a"));
    expect(notice!.body).toContain("still read-only");
    expect(notice!.body).not.toContain("writable");
  });

  it("not of an invoice that is paid, void or for storage, which no grace is about", async () => {
    for (const set of [{ status: "paid" }, { status: "void", voidedAt: at(0) }, { kind: "storage", storageGb: 1 }] as const) {
      expect(answer(await extend(await add(set)))).toEqual([409, "INVOICE_NOT_PAYABLE"]);
    }
  });

  // An invoice that has been through a lock is `overdue`.
  it.each<["open" | "overdue", number | null, string]>([
    ["open", 9, "active"],
    ["overdue", 9, "active"],
    ["open", -0.01, "read_only"],
    ["overdue", -0.01, "read_only"],
    // A failed payment nobody gave more time (F11).
    ["overdue", null, "read_only"],
  ])("counts when another invoice is paid: one that is %s with grace of %s days leaves the workspace %s", async (status, grace, then) => {
    const paid = await add({ status: "overdue", dueAt: at(-9) });
    await add({ status, dueAt: grace === null ? at(-1) : at(-9), graceUntil: grace === null ? null : at(grace) });
    await setWorkspace({ status: "read_only", lockSource: "overdue" });
    expect((await record(paid)).statusCode).toBe(200);
    expect(await workspaceA()).toMatchObject({ status: then });
  });
});

describe("the setup fee", () => {
  const fee = (status: string, expectedRowVersion: number, options = {}) =>
    command("setup-fee", { status, reference: REFERENCE, expectedRowVersion }, options);

  it("is recorded against the version the admin saw, with its reference in the audit log", async () => {
    const before = await workspaceA();
    const response = await fee("paid", before.rowVersion);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ workspace: { setupFeeStatus: "paid", rowVersion: before.rowVersion + 1 } });
    expect(answer(await fee("waived", before.rowVersion))).toEqual([409, "STALE_RESOURCE"]);
    expect(await workspaceA()).toMatchObject({ setupFeeStatus: "paid" });
    const rows = await audits("workspace.setup_fee_recorded", "a");
    expect(rows).toMatchObject([{ metadata: { from: "pending", to: "paid", reference: REFERENCE } }]);
    expect((await fee("pending", before.rowVersion + 1)).statusCode).toBe(400);
  });

  it("does not write over what the workspace settings changed meanwhile", async () => {
    const { rowVersion } = await workspaceA();
    const patched = await app.inject({
      method: "PATCH",
      url: "/api/v1/platform/workspaces/a/settings",
      headers: { cookie },
      // The fee has its own route: the settings no longer write it.
      payload: { setupFeeStatus: "waived", priceCents: 4200 },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json()).toMatchObject({ workspace: { setupFeeStatus: "pending", rowVersion: rowVersion + 1 } });
    expect(answer(await fee("paid", rowVersion))).toEqual([409, "STALE_RESOURCE"]);
    expect(await workspaceA()).toMatchObject({ setupFeeStatus: "pending" });
  });
});

describe("a request sent again", () => {
  it("gets the first answer and does nothing more; with another body it is refused", async () => {
    const { rowVersion } = await workspaceA();
    const [paid, gone, extended] = [await add(), await add(), await add()];
    const until = at(30).toISOString();
    const cases: [string, object, object, string, string][] = [
      ["setup-fee", { status: "paid", expectedRowVersion: rowVersion }, { status: "waived", expectedRowVersion: rowVersion }, "workspace.setup_fee_recorded", "a"],
      [`billing/invoices/${paid}/record-payment`, { method: "cash" }, { method: "other" }, "billing.payment_recorded", paid],
      [`billing/invoices/${gone}/void`, { reason: "one" }, { reason: "two" }, "billing.invoice_voided", gone],
      [`billing/invoices/${extended}/extend-grace`, { until }, { until: at(31).toISOString() }, "billing.grace_extended", extended],
    ];
    for (const [path, body, other, action, target] of cases) {
      const key = randomUUID();
      const audited = (await audits(action, target)).length;
      const first = await command(path, body, { key });
      expect([path, first.statusCode]).toEqual([path, 200]);
      const again = await command(path, body, { key });
      expect([path, again.statusCode, again.json()]).toEqual([path, 200, first.json()]);
      expect([path, (await command(path, other, { key })).statusCode]).toEqual([path, 422]);
      expect([path, (await audits(action, target)).length]).toEqual([path, audited + 1]);
    }
  });
});

describe("what the owner reads of it", () => {
  it("the method and the date, never the reference, the reason or who recorded it", async () => {
    const [paid, gone] = [await add(), await add()];
    expect((await record(paid)).statusCode).toBe(200);
    expect((await voidIt(gone)).statusCode).toBe(200);
    await setAdmin(false);
    for (const url of ["/billing", "/billing/invoices"]) {
      const response = await asOwnerA("GET", url);
      const { invoices } = response.json() as { invoices: { id: string }[] };
      expect(invoices.find((row) => row.id === paid)).toMatchObject({ status: "paid", paymentMethod: "bank_transfer", paidAt: expect.any(String) });
      expect(response.body).not.toMatch(/voidReason|paymentReference|recordedById/);
      expect(response.body).not.toContain(REFERENCE);
      expect(response.body).not.toContain(REASON);
    }
    await setWorkspace({ planConfig: { ...DEFAULT_PLAN_CONFIG, priceCents: 9900, currency: "INR", storagePricePerGbCents: 100 } });
    for (const [url, payload] of [["/billing/invoices", {}], ["/billing/storage", { gigabytes: 1 }]] as const) {
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/workspace${url}`,
        headers: { cookie, "x-workspace-slug": "studio-a", "idempotency-key": randomUUID() },
        payload,
      });
      expect(response.statusCode, response.body).toBe(201);
      expect(response.body).not.toMatch(/voidReason|paymentReference|recordedById/);
    }
  });
});

describe("the owner's invitation", () => {
  /** A workspace as the console makes one, with its owner still to come. */
  async function pending() {
    const slug = `new-${randomUUID().slice(0, 8)}`;
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/platform/workspaces",
      headers: { cookie },
      payload: { name: "New studio", slug, ownerName: "Ola", ownerEmail: `${slug}@starship.test` },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { workspace, ownerInvitation } = created.json() as { workspace: { id: string }; ownerInvitation: { id: string; email: string } };
    mails = [];
    return { id: workspace.id, invitationId: ownerInvitation.id, email: ownerInvitation.email };
  }
  const resend = (workspace: string, key: string = randomUUID()) => command("owner-invitation/resend", {}, { workspace, key });
  const of = (id: string) => handle.db.select().from(invitations).where(eq(invitations.workspaceId, id));

  it("goes out again, also when it had run out; the old link is dead", async () => {
    const w = await pending();
    await handle.db.update(invitations).set({ expiresAt: at(-1) }).where(eq(invitations.id, w.invitationId));
    const key = randomUUID();
    const response = await resend(w.id, key);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ workspace: { id: w.id }, ownerInvitation: { email: w.email, status: "pending" } });
    expect((await resend(w.id, key)).json()).toEqual(response.json());
    const rows = await of(w.id);
    const fresh = rows.find((row) => row.status === "pending")!;
    expect(rows.map((row) => row.status).sort()).toEqual(["canceled", "pending"]);
    expect(fresh).toMatchObject({ role: "agency_owner", email: w.email });
    expect(fresh.expiresAt.getTime()).toBeGreaterThan(at(6.9).getTime());
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: w.email, type: "workspace_invitation" });
    expect(mails[0]!.url).toContain(fresh.id);
    expect(await audits("invitation.resent", fresh.id)).toHaveLength(1);
  });

  it("not once the workspace has an owner, nor when there never was one to send", async () => {
    expect(answer(await resend("a"))).toEqual([409, "INVITATION_NOT_PENDING"]);
    const w = await pending();
    await handle.db.delete(invitations).where(eq(invitations.id, w.invitationId));
    expect(answer(await resend(w.id))).toEqual([404, "INVITATION_NOT_FOUND"]);
    expect(mails).toEqual([]);
  });

  it("two at once both answer, and leave one invitation pending", async () => {
    const w = await pending();
    const [one, two] = await inOrder({ table: "invitations", id: w.invitationId }, () => resend(w.id), () => resend(w.id));
    expect([one.statusCode, two.statusCode]).toEqual([200, 200]);
    expect((await of(w.id)).filter((row) => row.status === "pending")).toHaveLength(1);
  });

  it("an accept that is under way wins: nothing is sent to an owner", async () => {
    const w = await pending();
    const [member] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "member-b"));
    const accept = await handle.pool.connect();
    try {
      await accept.query("BEGIN");
      await accept.query("UPDATE invitations SET status = 'accepted' WHERE id = $1", [w.invitationId]);
      await accept.query("INSERT INTO workspace_members (id, workspace_id, user_id, role) VALUES ($1, $2, $3, 'agency_owner')", [randomUUID(), w.id, member!.userId]);
      const sent = Promise.resolve(resend(w.id));
      const { waitForLockWaits } = await import("@repo/db/testing");
      await waitForLockWaits(handle.pool, 1);
      await accept.query("COMMIT");
      expect(answer(await sent)).toEqual([409, "INVITATION_NOT_PENDING"]);
    } finally {
      await accept.query("ROLLBACK");
      accept.release();
    }
    expect((await of(w.id)).map((row) => row.status)).toEqual(["accepted"]);
    expect(mails).toEqual([]);
  });
});

describe("workspace.status_changed", () => {
  const changes = async () =>
    (await handle.db.select().from(outboxEvents).where(and(eq(outboxEvents.type, "workspace.status_changed"), eq(outboxEvents.aggregateId, "a"))).orderBy(outboxEvents.id)).map(
      (event) => event.payload,
    );
  beforeEach(() => handle.db.delete(outboxEvents).where(eq(outboxEvents.type, "workspace.status_changed")));
  const move = async (status: string, reason?: string) => {
    const { rowVersion } = await workspaceA();
    const response = await app.inject({
      method: "PATCH",
      url: "/api/v1/platform/workspaces/a/status",
      headers: { cookie },
      payload: { status, reason, expectedRowVersion: rowVersion },
    });
    expect(response.statusCode, response.body).toBe(200);
  };

  it("tells of every move, by whoever, without the admin's reason", async () => {
    await move("read_only", REASON);
    await move("active");
    const id = await add();
    await signedWebhook("manual", { eventId: `evt-${randomUUID()}`, eventType: "invoice.payment_failed", workspaceId: "a", invoiceId: id });
    await handle.db.update(workspaceInvoices).set({ dueAt: at(-9) }).where(eq(workspaceInvoices.id, id));
    await hourlyCheck(createRepository(handle.db).systemScope("a", "test"), { actorUserId: null });
    expect((await pay(id)).statusCode).toBe(200);
    expect(await changes()).toEqual([
      { from: "active", to: "read_only" },
      { from: "read_only", to: "active" },
      { from: "active", to: "past_due" },
      { from: "past_due", to: "read_only" },
      { from: "read_only", to: "active" },
    ]);
  });

  it("is not written when nothing moves, nor when the move is refused", async () => {
    expect((await record(await add())).statusCode).toBe(200);
    const stale = await app.inject({
      method: "PATCH",
      url: "/api/v1/platform/workspaces/a/status",
      headers: { cookie },
      payload: { status: "read_only", reason: REASON, expectedRowVersion: 99_999 },
    });
    expect(stale.statusCode).toBe(409);
    expect(await changes()).toEqual([]);
  });
});

describe("locking a workspace that is already locked for non-payment", () => {
  const lock = async (reason?: string) => {
    const { rowVersion } = await workspaceA();
    return app.inject({
      method: "PATCH",
      url: "/api/v1/platform/workspaces/a/status",
      headers: { cookie },
      payload: { status: "read_only", reason, expectedRowVersion: rowVersion },
    });
  };

  it("makes the lock the admin's, audited with the reason, so that the payment leaves it", async () => {
    const id = await add({ status: "overdue", dueAt: at(-9) });
    await setWorkspace({ status: "read_only", lockSource: "overdue" });

    const unexplained = await lock();
    expect(unexplained.statusCode, unexplained.body).toBe(409);
    expect(await workspaceA()).toMatchObject({ lockSource: "overdue" });

    const response = await lock("Chargeback under review");
    expect(response.statusCode, response.body).toBe(200);
    expect(await workspaceA()).toMatchObject({ status: "read_only", lockSource: "admin" });
    const locks = (await audits("workspace.status_updated", "a")).filter((row) => (row.metadata as { command?: string }).command === "admin_lock");
    expect(locks.at(-1)!.metadata).toMatchObject({ previousStatus: "read_only", nextStatus: "read_only", reason: "Chargeback under review" });
    expect((await lock("Again")).statusCode).toBe(409);

    const paid = await record(id, { method: "cash", reference: undefined });
    expect(paid.statusCode, paid.body).toBe(200);
    expect(await invoice(id)).toMatchObject({ status: "paid" });
    expect(await workspaceA()).toMatchObject({ status: "read_only", lockSource: "admin" });
  });
});

describe("races, each order forced", () => {
  it("two admins record one payment: one is told it is paid, the space is added once", async () => {
    const id = await add({ kind: "storage", storageGb: 3 });
    const quota = (await workspaceA()).planConfig.storageQuotaBytes;
    const [one, two] = await inOrder(WORKSPACE_A, () => record(id), () => record(id, { method: "cash" }));
    expect([answer(one)[0], ...answer(two)]).toEqual([200, 409, "INVOICE_NOT_PAYABLE"]);
    expect(await invoice(id)).toMatchObject({ paymentMethod: "bank_transfer" });
    expect((await workspaceA()).planConfig.storageQuotaBytes).toBe(quota + 3_000_000_000);
    expect(await audits("billing.payment_recorded", id)).toHaveLength(1);
  });

  it.each([true, false])("a void and a provider's payment, void first: %s", async (voidFirst) => {
    const id = await add();
    if (voidFirst) {
      const [gone, paid] = await inOrder(WORKSPACE_A, () => voidIt(id), () => pay(id));
      expect([gone.statusCode, paid.statusCode]).toEqual([200, 200]);
      // The money came: it is honoured, and the row keeps both dates (Q3).
      expect(await invoice(id)).toMatchObject({ status: "paid", voidReason: REASON, voidedAt: expect.any(Date), paidAt: expect.any(Date) });
      expect(await audits("billing.invoice_paid", id)).toMatchObject([{ metadata: { paidAfterVoid: true } }]);
    } else {
      const [paid, gone] = await inOrder(WORKSPACE_A, () => pay(id), () => voidIt(id));
      expect([paid.statusCode, ...answer(gone)]).toEqual([200, 409, "INVOICE_NOT_VOIDABLE"]);
      expect(await invoice(id)).toMatchObject({ status: "paid", voidedAt: null });
    }
  });

  it.each([true, false])("more grace and the check, grace first: %s", async (graceFirst) => {
    const id = await add({ dueAt: at(-8) });
    const check = () => command("billing/run-grace-check", {});
    const [first, second] = graceFirst
      ? await inOrder(WORKSPACE_A, () => extend(id), check)
      : await inOrder(WORKSPACE_A, check, () => extend(id));
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(await workspaceA()).toMatchObject(graceFirst ? { status: "active" } : { status: "read_only", lockSource: "overdue" });
  });

  it.each([true, false])("an admin's lock and a payment, lock first: %s", async (lockFirst) => {
    const id = await add({ status: "overdue" });
    await setWorkspace({ status: "past_due" });
    const { rowVersion } = await workspaceA();
    const lock = () =>
      app.inject({
        method: "PATCH",
        url: "/api/v1/platform/workspaces/a/status",
        headers: { cookie },
        payload: { status: "read_only", reason: "Chargeback", expectedRowVersion: rowVersion },
      });
    if (lockFirst) {
      const [locked, paid] = await inOrder(WORKSPACE_A, lock, () => record(id));
      expect([locked.statusCode, paid.statusCode]).toEqual([200, 200]);
      expect(await workspaceA()).toMatchObject({ status: "read_only", lockSource: "admin" });
    } else {
      // The admin saw a workspace that was past due; it is active now, so they look again before locking it.
      const [paid, locked] = await inOrder(WORKSPACE_A, () => record(id), lock);
      expect([paid.statusCode, ...answer(locked)]).toEqual([200, 409, "STALE_RESOURCE"]);
      expect(await workspaceA()).toMatchObject({ status: "active", lockSource: null });
    }
    expect(await invoice(id)).toMatchObject({ status: "paid" });
  });
});
