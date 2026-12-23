/** Migration 0025 (B7b): what an invoice records of its grace date, its void and its payment. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase("invoice_fields");
  await database.migrator.pool.query(`insert into workspaces (id, name, slug) values ('a', 'A', 'a-ws')`);
}, 60_000);
afterAll(async () => {
  await database?.drop();
});

const DUE = "2026-12-01T00:00:00Z";
async function insert(set: Record<string, unknown>) {
  const row: Record<string, unknown> = { id: randomUUID(), workspace_id: "a", amount_cents: 1, due_at: DUE, ...set };
  const keys = Object.keys(row);
  await database.runtime.pool.query(
    `insert into workspace_invoices (${keys.join(", ")}) values (${keys.map((_, n) => `$${n + 1}`).join(", ")})`,
    Object.values(row),
  );
}

describe("workspace_invoices", () => {
  it.each<[string, Record<string, unknown>, string | null]>([
    ["grace after the due date", { grace_until: "2026-12-01T00:00:01Z" }, null],
    ["grace on the due date", { grace_until: DUE }, "workspace_invoices_grace_check"],
    ["void with its date", { status: "void", voided_at: DUE }, null],
    ["void without a date", { status: "void" }, "workspace_invoices_voided_check"],
    ["paid after it was voided", { status: "paid", voided_at: DUE, void_reason: "twice" }, null],
    ["a reason of 500", { void_reason: "x".repeat(500) }, null],
    ["a reason of 501", { void_reason: "x".repeat(501) }, "workspace_invoices_void_reason_check"],
    ["a known method", { payment_method: "bank_transfer" }, null],
    ["an unknown method", { payment_method: "barter" }, "workspace_invoices_payment_method_check"],
    ["a reference of 160", { payment_reference: "x".repeat(160) }, null],
    ["a reference of 161", { payment_reference: "x".repeat(161) }, "workspace_invoices_payment_reference_check"],
  ])("%s", async (_name, set, constraint) => {
    if (constraint === null) await expect(insert(set)).resolves.toBeUndefined();
    else await expect(insert(set)).rejects.toMatchObject({ code: "23514", constraint });
  });
});
