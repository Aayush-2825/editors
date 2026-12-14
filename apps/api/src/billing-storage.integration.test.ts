/** The owner buying storage (`billing_purchase_storage`); capacity comes only from payment. */
import { randomUUID } from "node:crypto";
import {
  and,
  auditLogs,
  DEFAULT_PLAN_CONFIG,
  eq,
  workspaceInvoices,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, cookie, handle, startHarness, stopHarness } from "../test/fixtures.js";

beforeAll(startHarness, 60_000);
afterAll(stopHarness);

const QUOTA = DEFAULT_PLAN_CONFIG.storageQuotaBytes;
const priced = { ...DEFAULT_PLAN_CONFIG, storagePricePerGbCents: 500 };

const buy = (payload: object, key: string = randomUUID()) =>
  app.inject({
    method: "POST",
    url: "/api/v1/workspace/billing/storage",
    headers: { cookie, "x-workspace-slug": "studio-a", "idempotency-key": key },
    payload,
  });

const setWorkspace = (set: Partial<typeof workspaces.$inferInsert>) =>
  handle.db.update(workspaces).set(set).where(eq(workspaces.id, "a"));
const setRole = (role: "agency_owner" | "project_manager" | "editor") =>
  handle.db.update(workspaceMembers).set({ role }).where(eq(workspaceMembers.id, "member-a"));
const invoicesOfA = () =>
  handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.workspaceId, "a"));
const workspaceA = async () => (await handle.db.select().from(workspaces).where(eq(workspaces.id, "a")))[0]!;
const quota = async () => (await workspaceA()).planConfig.storageQuotaBytes;

beforeEach(async () => {
  await handle.db.delete(workspaceInvoices).where(eq(workspaceInvoices.workspaceId, "a"));
  await setRole("agency_owner");
  await setWorkspace({ status: "active", lockSource: null, planConfig: priced });
});

describe("buying storage", () => {
  it("bills GB times the price, ignores a client amount and grants nothing yet", async () => {
    const response = await buy({ gigabytes: 20, amountCents: 1, currency: "XXX" });
    expect(response.statusCode, response.body).toBe(201);
    const [invoice] = await invoicesOfA();
    expect(invoice).toMatchObject({ amountCents: 10_000, currency: "USD", storageGb: 20, status: "open" });
    expect(await quota()).toBe(QUOTA);
    const audits = await handle.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.targetId, invoice!.id), eq(auditLogs.action, "billing.storage_purchase_requested")));
    expect(audits).toHaveLength(1);
  });

  it("makes one invoice for a repeated request", async () => {
    const key = randomUUID();
    const first = await buy({ gigabytes: 5 }, key);
    const replay = await buy({ gigabytes: 5 }, key);
    expect(replay.json()).toEqual(first.json());
    expect(await invoicesOfA()).toHaveLength(1);
  });

  it.each([0, 1001, 1.5])("rejects %s GB", async (gigabytes) => {
    expect((await buy({ gigabytes })).statusCode).toBe(400);
  });

  it.each(["project_manager", "editor"] as const)("is 403 for a %s", async (role) => {
    await setRole(role);
    const response = await buy({ gigabytes: 1 });
    expect(response.statusCode, response.body).toBe(403);
    expect(await invoicesOfA()).toEqual([]);
  });

  it("works in a read-only workspace", async () => {
    await setWorkspace({ status: "read_only", lockSource: "overdue" });
    expect((await buy({ gigabytes: 1 })).statusCode).toBe(201);
  });

  it("is 409 while storage has no price", async () => {
    await setWorkspace({ planConfig: DEFAULT_PLAN_CONFIG });
    const response = await buy({ gigabytes: 1 });
    expect(response.json()).toMatchObject({ code: "STORAGE_PRICE_NOT_SET" });
    expect(response.statusCode).toBe(409);
  });

  it("allows three unpaid storage invoices, also when asked at once", async () => {
    const statuses = (await Promise.all([1, 2, 3, 4, 5].map(() => buy({ gigabytes: 1 })))).map((r) => r.statusCode);
    expect(statuses.sort()).toEqual([201, 201, 201, 409, 409]);
    expect(await invoicesOfA()).toHaveLength(3);
    expect((await buy({ gigabytes: 1 })).json()).toMatchObject({ code: "STORAGE_INVOICE_LIMIT" });
  });
});
