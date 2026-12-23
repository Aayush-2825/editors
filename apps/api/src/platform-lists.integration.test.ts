/** The console's two lists of workspaces: paged, searched, and as many queries for 50 workspaces as for one. */
import { randomUUID } from "node:crypto";
import {
  DEFAULT_PLAN_CONFIG,
  eq,
  generateId,
  invitations,
  users,
  workspaceInvoices,
  workspaceMembers,
  workspaceResources,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, cookie, handle, startHarness, stopHarness } from "../test/fixtures.js";
import { queriesOf } from "../test/queries.js";

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY);
const LISTS = ["workspaces", "billing"] as const;
type Row = Record<string, unknown> & { id: string };

const list = async (path: (typeof LISTS)[number], query: Record<string, string> = {}, status = 200) => {
  const response = await app.inject({ method: "GET", url: `/api/v1/platform/${path}`, query, headers: { cookie } });
  expect(response.statusCode, response.body).toBe(status);
  return response.json() as { workspaces: Row[]; nextCursor: string | null; code?: string };
};
const idsOf = async (path: (typeof LISTS)[number], query: Record<string, string>) => (await list(path, query)).workspaces.map((row) => row.id);

/** 60 workspaces, made two at a time in the same instant, each with a member, an invitation, storage and an invoice. */
const many = Array.from({ length: 60 }, (_, n) => `many-${String(n).padStart(2, "0")}`);

let admin = "";

beforeAll(async () => {
  await startHarness();
  const { db } = handle;
  const [maya] = await db.update(users).set({ isPlatformAdmin: true }).where(eq(users.email, "maya@starship.test")).returning();
  admin = maya!.id;
  await db.insert(workspaces).values(
    many.map((id, n) => ({
      id,
      name: `Many ${n}`,
      slug: id,
      status: n % 10 === 0 ? ("past_due" as const) : ("active" as const),
      createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, Math.floor(n / 2))),
    })),
  );
  await db.insert(workspaceMembers).values(many.map((workspaceId) => ({ id: generateId(), workspaceId, userId: admin, role: "editor" as const })));
  await db.insert(invitations).values(
    many.map((workspaceId) => ({ id: generateId(), workspaceId, email: "x@many.test", role: "editor" as const, inviterId: admin, expiresAt: at(1) })),
  );
  await db.insert(workspaceResources).values(many.map((workspaceId, n) => ({ id: generateId(), workspaceId, title: "R", fileName: "r.zip", url: "https://files.test/r", sizeBytes: n + 1 })));
  await db.insert(workspaceInvoices).values(many.map((workspaceId, n) => ({ id: generateId(), workspaceId, amountCents: n + 1, currency: "INR", dueAt: at(1) })));
}, 60_000);
afterAll(stopHarness);

describe.each(LISTS)("GET /platform/%s", (path) => {
  it("gives every workspace once, newest first, page after page", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await list(path, { limit: "7", search: "many-", ...(cursor ? { cursor } : {}) });
      expect(page.workspaces.length).toBeLessThanOrEqual(7);
      seen.push(...page.workspaces.map((row) => row.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([...many].reverse());
  });

  it("gives 50 without a limit, at most 100, and refuses a cursor of another list", async () => {
    const first = await list(path);
    expect(first.workspaces).toHaveLength(50);
    expect(first.nextCursor).toEqual(expect.any(String));
    await list(path, { limit: "101" }, 400);
    const other = LISTS.find((name) => name !== path)!;
    expect(await list(other, { cursor: first.nextCursor! }, 400)).toMatchObject({ code: "INVALID_CURSOR" });
    expect(await list(path, { cursor: first.nextCursor!, status: "active" }, 400)).toMatchObject({ code: "INVALID_CURSOR" });
  });

  it("searches name and slug as they are written, and filters by status", async () => {
    expect(await idsOf(path, { search: "mAnY 59" })).toEqual(["many-59"]);
    expect(await idsOf(path, { search: "many-07" })).toEqual(["many-07"]);
    expect(await idsOf(path, { search: "many_07" })).toEqual([]);
    expect(await idsOf(path, { search: "%" })).toEqual([]);
    expect(await idsOf(path, { search: "many-", status: "past_due" })).toEqual(["many-50", "many-40", "many-30", "many-20", "many-10", "many-00"]);
    await list(path, { status: "gone" }, 400);
  });

  it("sends as many queries for 50 workspaces as for one", async () => {
    const one = await queriesOf(() => list(path, { limit: "1", search: "many-" }));
    expect(one).toBeGreaterThan(0);
    expect(await queriesOf(() => list(path, { limit: "50", search: "many-" }))).toBe(one);
  });
});

it("counts the members and the pending invitations of each workspace, not of another", async () => {
  await handle.db.insert(invitations).values({ id: generateId(), workspaceId: "many-01", email: "y@many.test", role: "editor", status: "canceled", inviterId: admin, expiresAt: at(1) });
  await handle.db.insert(workspaces).values({ id: "empty", name: "Empty", slug: "empty" });
  const { workspaces: rows } = await list("workspaces", { search: "many-01" });
  expect(rows).toMatchObject([{ id: "many-01", memberCount: 1, pendingInvitationCount: 1 }]);
  expect((await list("workspaces", { search: "empty" })).workspaces).toMatchObject([{ id: "empty", memberCount: 0, pendingInvitationCount: 0 }]);
});

describe("what a workspace owes", () => {
  const owing = async (invoices: Partial<typeof workspaceInvoices.$inferInsert>[]) => {
    const id = `owes-${randomUUID()}`;
    await handle.db.insert(workspaces).values({ id, name: id, slug: id, planConfig: { ...DEFAULT_PLAN_CONFIG, currency: "INR" } });
    if (invoices.length > 0) {
      await handle.db.insert(workspaceInvoices).values(invoices.map((set) => ({ id: generateId(), workspaceId: id, amountCents: 100, currency: "INR", dueAt: at(1), ...set })));
    }
    return (await list("billing", { search: id })).workspaces[0]!;
  };

  it("adds up the unpaid ones only, and says since when", async () => {
    const oldest = at(-3);
    expect(
      await owing([
        { amountCents: 500, status: "overdue", dueAt: oldest },
        { amountCents: 40 },
        { amountCents: 9999, status: "paid", dueAt: at(-30) },
        { amountCents: 9999, status: "void", dueAt: at(-30), voidedAt: at(-1) },
      ]),
    ).toMatchObject({ amountDueCents: 540, currency: "INR", overdueInvoiceCount: 1, openInvoiceCount: 1, oldestDueAt: oldest.toISOString() });
  });

  it("never adds two currencies together", async () => {
    const row = await owing([{ amountCents: 500, dueAt: at(-1) }, { amountCents: 70, currency: "USD", dueAt: at(-2) }, { amountCents: 30, currency: "USD" }]);
    expect(row).toMatchObject({ amountDueCents: 100, currency: "USD", openInvoiceCount: 3 });
    expect(row.amountsDue).toEqual([
      { currency: "USD", amountCents: 100 },
      { currency: "INR", amountCents: 500 },
    ]);
  });

  it("is nothing, in the currency of its plan, without an invoice", async () => {
    expect(await owing([])).toMatchObject({ amountDueCents: 0, currency: "INR", amountsDue: [], oldestDueAt: null, overdueInvoiceCount: 0, openInvoiceCount: 0, billedBytes: 0 });
  });

  it("shows the storage each one is billed for", async () => {
    expect((await list("billing", { search: "many-41" })).workspaces).toMatchObject([{ billedBytes: 42 }]);
  });
});
