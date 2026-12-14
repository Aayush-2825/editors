/** F11 actions under `/api/v1/platform/workspaces/:id/billing/*` (D17). */
import { randomUUID } from "node:crypto";
import { and, auditLogs, eq, users, workspaceInvoices, workspaces } from "@repo/db/testing";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, B_MARK, cookie, handle, startHarness, stopHarness } from "../test/fixtures.js";

beforeAll(startHarness, 60_000);
afterAll(stopHarness);

const call = (method: InjectOptions["method"], path: string, payload?: object, workspace = "b") =>
  app.inject({
    method,
    url: `/api/v1/platform/workspaces/${workspace}/${path}`,
    headers: { cookie, "idempotency-key": randomUUID() },
    ...(payload ? { payload } : {}),
  });

/** The harness signs in workspace A's owner; the flag alone opens the console. */
const setPlatformAdmin = (isPlatformAdmin: boolean) =>
  handle.db.update(users).set({ isPlatformAdmin }).where(eq(users.email, "maya@starship.test"));

describe("platform billing", () => {
  it("refuses anyone who is not a platform admin", async () => {
    expect((await call("GET", "billing")).statusCode).toBe(403);
    expect((await call("POST", "billing/invoices", { amountCents: 100 })).statusCode).toBe(403);
    expect((await call("POST", "billing/run-grace-check")).statusCode).toBe(403);
  });

  it("reports totals and invoices without any content", async () => {
    await setPlatformAdmin(true);
    const response = await call("GET", "billing");
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ workspace: { id: "b" }, billedBytes: 0, previewBytes: 0 });
    // The workspace's own name is metadata; nothing inside it is named.
    expect(response.body.replace(`"name":"${B_MARK}"`, "")).not.toContain(B_MARK);
  });

  it("answers 404 for a workspace that does not exist", async () => {
    expect((await call("GET", "billing", undefined, "missing")).statusCode).toBe(404);
    expect((await call("POST", "billing/run-grace-check", undefined, "missing")).statusCode).toBe(404);
  });

  it("creates an invoice and audits it in the workspace", async () => {
    const response = await call("POST", "billing/invoices", { amountCents: 4900 });
    expect(response.statusCode, response.body).toBe(201);
    const { invoice } = response.json() as { invoice: { id: string } };
    const [row] = await handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, invoice.id));
    expect(row).toMatchObject({ workspaceId: "b", amountCents: 4900, status: "open" });
    const audits = await handle.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.targetId, invoice.id), eq(auditLogs.action, "billing.invoice_created")));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ workspaceId: "b" });
  });

  it("locks only the named workspace when its invoice is past grace", async () => {
    await handle.db.insert(workspaceInvoices).values({
      id: "b-overdue",
      workspaceId: "b",
      amountCents: 100,
      status: "open",
      dueAt: new Date(Date.now() - 8 * 86_400_000),
    });
    const response = await call("POST", "billing/run-grace-check");
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ transitionedToReadOnly: true, overdueCount: 1 });
    const statuses = await handle.db.select({ id: workspaces.id, status: workspaces.status }).from(workspaces);
    expect(Object.fromEntries(statuses.map((w) => [w.id, w.status]))).toEqual({ a: "active", b: "read_only" });
  });

  it("has no grace check on the tenant routes", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/billing/run-grace-check",
      headers: { cookie, "x-workspace-slug": "studio-a" },
    });
    expect(response.statusCode).toBe(404);
  });
});
