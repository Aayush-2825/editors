/** The owner paying for their own plan (`billing_pay`). */
import { randomUUID } from "node:crypto";
import {
  and,
  auditLogs,
  DEFAULT_PLAN_CONFIG,
  eq,
  users,
  workspaceInvoices,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, cookie, handle, signedWebhook, startHarness, stopHarness } from "../test/fixtures.js";
import { validateApiEnv } from "./env.js";

beforeAll(startHarness, 60_000);
afterAll(stopHarness);

const pay = (payload: object, key: string | null = randomUUID()) =>
  app.inject({
    method: "POST",
    url: "/api/v1/workspace/billing/invoices",
    headers: { cookie, "x-workspace-slug": "studio-a", ...(key ? { "idempotency-key": key } : {}) },
    payload,
  });

const setWorkspace = (set: Partial<typeof workspaces.$inferInsert>) =>
  handle.db.update(workspaces).set(set).where(eq(workspaces.id, "a"));
const setRole = (role: "agency_owner" | "project_manager" | "editor") =>
  handle.db.update(workspaceMembers).set({ role }).where(eq(workspaceMembers.id, "member-a"));
const invoicesOfA = () =>
  handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.workspaceId, "a"));

beforeEach(async () => {
  await setRole("agency_owner");
  // Pay goes to the unpaid plan invoice when there is one (D17): each test starts with none.
  await handle.db.update(workspaceInvoices).set({ status: "void", voidedAt: new Date() }).where(eq(workspaceInvoices.workspaceId, "a"));
  await setWorkspace({
    status: "active",
    planConfig: { ...DEFAULT_PLAN_CONFIG, priceCents: 9900, currency: "USD" },
  });
});

describe("owner plan payment", () => {
  it("bills the plan's price, whatever amount the client sends", async () => {
    const response = await pay({ provider: "stripe", amountCents: 1, currency: "XXX" });
    expect(response.statusCode, response.body).toBe(201);
    const { invoice } = response.json() as { invoice: { id: string } };
    const [row] = (await invoicesOfA()).filter((i) => i.id === invoice.id);
    expect(row).toMatchObject({ amountCents: 9900, currency: "USD", provider: "stripe", status: "open" });
    const audits = await handle.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.targetId, invoice.id), eq(auditLogs.action, "billing.invoice_created")));
    expect(audits).toHaveLength(1);
  });

  it("creates one invoice for one key, sent twice or at once", async () => {
    const before = (await invoicesOfA()).length;
    const key = randomUUID();
    const first = await pay({ provider: "stripe" }, key);
    const replay = await pay({ provider: "stripe" }, key);
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json()).toEqual(first.json());

    const both = randomUUID();
    const raced = await Promise.all([pay({ provider: "stripe" }, both), pay({ provider: "stripe" }, both)]);
    expect(raced.map((r) => r.statusCode)).toContain(201);
    // The second press found the first's invoice unpaid and went to it.
    expect((await invoicesOfA()).length).toBe(before + 1);
  });

  it("requires a key, and refuses one reused for another request", async () => {
    expect((await pay({ provider: "stripe" }, null)).statusCode).toBe(400);
    const key = randomUUID();
    await pay({ provider: "stripe" }, key);
    expect((await pay({ provider: "razorpay" }, key)).statusCode).toBe(422);
  });

  it.each(["project_manager", "editor"] as const)("is 403 for a %s", async (role) => {
    await setRole(role);
    const before = await invoicesOfA();
    const response = await pay({ provider: "stripe" });
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ code: "FORBIDDEN", reason: "role" });
    expect(await invoicesOfA()).toEqual(before);
  });

  it("still works in a read-only workspace", async () => {
    await setWorkspace({ status: "read_only" });
    const response = await pay({ provider: "stripe" });
    expect(response.statusCode, response.body).toBe(201);
  });

  it("is 409 while the plan has no price, and the key can be used again", async () => {
    await setWorkspace({ planConfig: DEFAULT_PLAN_CONFIG });
    const key = randomUUID();
    const unpriced = await pay({ provider: "stripe" }, key);
    expect(unpriced.statusCode, unpriced.body).toBe(409);
    expect(unpriced.json()).toMatchObject({ code: "PLAN_PRICE_NOT_SET" });
    await setWorkspace({ planConfig: { ...DEFAULT_PLAN_CONFIG, priceCents: 500 } });
    expect((await pay({ provider: "stripe" }, key)).statusCode).toBe(201);
  });
});

describe("after a failed plan payment", () => {
  it("the grace check locks the past_due workspace once the grace period ends", async () => {
    const platformAdmin = (isPlatformAdmin: boolean) =>
      handle.db.update(users).set({ isPlatformAdmin }).where(eq(users.email, "maya@starship.test"));
    await handle.db.insert(workspaceInvoices).values({
      id: "failed-plan",
      workspaceId: "a",
      amountCents: 9900,
      status: "open",
      dueAt: new Date(Date.now() - 8 * 86_400_000),
    });
    try {
      // The provider reports the failure: the invoice is `overdue` and the workspace `past_due`, still writable.
      const failed = await signedWebhook("manual", {
        eventId: "evt-failed-plan",
        eventType: "invoice.payment_failed",
        workspaceId: "a",
        invoiceId: "failed-plan",
      });
      expect(failed.statusCode, failed.body).toBe(200);
      expect((await invoicesOfA()).find((i) => i.id === "failed-plan")).toMatchObject({ status: "overdue" });
      expect((await handle.db.select().from(workspaces).where(eq(workspaces.id, "a")))[0]).toMatchObject({
        status: "past_due",
      });

      await platformAdmin(true);
      const grace = await app.inject({
        method: "POST",
        url: "/api/v1/platform/workspaces/a/billing/run-grace-check",
        headers: { cookie },
      });
      expect(grace.statusCode, grace.body).toBe(200);
      expect(grace.json()).toEqual({ transitionedToReadOnly: true, overdueCount: 1 });
      expect((await handle.db.select().from(workspaces).where(eq(workspaces.id, "a")))[0]).toMatchObject({
        status: "read_only",
        lockSource: "overdue",
      });
    } finally {
      await platformAdmin(false);
      await handle.db.delete(workspaceInvoices).where(eq(workspaceInvoices.id, "failed-plan"));
      await setWorkspace({ status: "active", lockSource: null });
    }
  });
});

describe("checkout return link", () => {
  it("goes back to the workspace's own host, not the root domain", async () => {
    const response = await pay({ provider: "manual" });
    expect((response.json() as { checkoutUrl: string }).checkoutUrl).toBe(
      "http://studio-a.localhost:3000/billing",
    );
  });
});

describe("listing invoices", () => {
  const list = () =>
    app.inject({
      method: "GET",
      url: "/api/v1/workspace/billing/invoices",
      headers: { cookie, "x-workspace-slug": "studio-a" },
    });

  it("returns the workspace's invoices and no other's", async () => {
    await pay({ provider: "manual" });
    const response = await list();
    expect(response.statusCode, response.body).toBe(200);
    const { invoices } = response.json() as { invoices: { id: string; workspaceId: string }[] };
    expect(invoices.map((i) => i.id).sort()).toEqual((await invoicesOfA()).map((i) => i.id).sort());
    expect(invoices.every((i) => i.workspaceId === "a")).toBe(true);
  });

  it("is 403 for anyone but the owner", async () => {
    await setRole("editor");
    expect((await list()).statusCode).toBe(403);
  });
});

describe("production configuration", () => {
  const env = {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://app_runtime@localhost:5432/codec",
    REDIS_URL: "redis://localhost:6379",
    ROOT_DOMAIN: "starship.test",
    APP_URL: "https://app.starship.test",
    API_URL: "https://api.starship.test",
    BETTER_AUTH_SECRET: "a-secret-that-is-at-least-32-characters",
    EMAIL_FROM: "noreply@starship.test",
    S3_ENDPOINT: "https://files.starship.test",
    S3_REGION: "auto",
    S3_BUCKET: "media",
    S3_ACCESS_KEY_ID: "key",
    S3_SECRET_ACCESS_KEY: "secret",
    TRUST_PROXY: "172.30.0.10,172.30.0.11",
    SHARE_LINK_TOKEN_KEYS: `k1:${Buffer.alloc(32, 1).toString("base64")}`,
  };

  it("starts with no payment provider, and not with half of one", () => {
    expect(() => validateApiEnv(env)).not.toThrow();
    expect(() => validateApiEnv({ ...env, STRIPE_SECRET_KEY: "sk_test_fixture" })).toThrow(/stripe is half configured/);
    expect(() => validateApiEnv({ ...env, STRIPE_SECRET_KEY: "sk_test_fixture", STRIPE_WEBHOOK_SECRET: "whsec_fixture" })).not.toThrow();
    expect(() => validateApiEnv({ ...env, RAZORPAY_KEY_ID: "rzp_test_fixture" })).toThrow(/razorpay is half configured/);
  });
});
