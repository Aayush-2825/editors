/**
 * B6c: one step shows the version to the client, opens their review, and makes
 * or reuses the link their guests need. All of it, or nothing.
 */
import { randomUUID } from "node:crypto";
import { loadShareTokens, markVersionReady } from "@repo/commands";
import { createRepository } from "@repo/db";
import {
  and, auditLogs, deliverables, eq, idempotencyKeys, outboxEvents, projects, reviewRequestReviewers, reviewRequests, shareLinks, versions, workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle, ownerPool } from "../test/fixtures.js";
import { Browser, makeLink, sha256 } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { as, category, deliverableRow, ids, json, startReviewsHarness, stopHarness, versionRow, world, type Who } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

const GINA = "gina@client.test";

/** A cut the studio approved inside, not shown to the client yet. */
async function approved() {
  const w = await world();
  await handle.db.update(versions).set({ reviewStatus: "internal_approved", isClientVisible: false }).where(eq(versions.id, w.versionId));
  await handle.db.update(deliverables).set({ status: "internal_approved" }).where(eq(deliverables.id, w.deliverableId));
  return w;
}
const send = async (who: Who, versionId: string, body: object = { clientUserIds: [ids.client] }, key: string | null = randomUUID()) =>
  as(who, "POST", `/videos/versions/${versionId}/send-to-client`, { expectedRowVersion: (await versionRow(versionId)).rowVersion, ...body }, key);
const codeOf = (response: { statusCode: number; body: string }) => [response.statusCode, (JSON.parse(response.body) as { code?: string }).code];
const linksOf = (deliverableId: string) => handle.db.select().from(shareLinks).where(eq(shareLinks.deliverableId, deliverableId));
const requestsOf = (versionId: string) => handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, versionId));
const sentEvents = (requestId: string) =>
  handle.db.select().from(outboxEvents).where(and(eq(outboxEvents.type, "delivery.sent_to_client"), eq(outboxEvents.aggregateId, requestId)));
const tokenOf = (url: string) => decodeURIComponent(url.split("/share/")[1]!);

describe("sending a version to the client", () => {
  it("shows it, asks the client, makes the guests' link and tells of it once", async () => {
    const w = await approved();
    const response = await send("pm", w.versionId, {
      clientUserIds: [ids.client],
      guestEmails: ["Gina@Client.test"],
      message: "The second cut",
      dueAt: "2030-01-05T10:00:00.000Z",
      link: { canComment: true, canDownload: true },
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = json(response);
    expect(Object.keys(body).sort()).toEqual(["reviewRequest", "shareLink", "task", "version"]);
    expect(body.version).toMatchObject({ id: w.versionId, reviewStatus: "in_review" });
    expect(body.task.category).toBe("in_review");
    expect(body.shareLink).toMatchObject({ id: expect.any(String), reused: false });
    expect(body.shareLink.url).toMatch(/^http:\/\/studio-a\.localhost:3000\/share\/[\w-]{43}$/);

    expect(await versionRow(w.versionId)).toMatchObject({ isClientVisible: true, reviewStatus: "in_review" });
    expect((await deliverableRow(w.deliverableId)).status).toBe("in_review");
    const [request] = await requestsOf(w.versionId);
    expect(request).toMatchObject({ stage: "client", rule: "any", isFinal: true, status: "open", message: "The second cut", requestedBy: ids.pm });
    const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, request!.id));
    expect(seats.map((seat) => seat.userId ?? seat.guestEmail).sort()).toEqual([ids.client, GINA].sort());

    const [link] = await linksOf(w.deliverableId);
    expect(link).toMatchObject({
      id: body.shareLink.id, scopeType: "deliverable", projectId: "project-a", mode: "review", canApprove: true, canComment: true, canDownload: true,
      status: "active", passcodeHash: null, createdById: ids.pm, tokenHash: sha256(tokenOf(body.shareLink.url)),
    });
    expect(link!.tokenKeyId).not.toBeNull();

    const audits = await handle.db.select().from(auditLogs).where(and(eq(auditLogs.action, "version.sent_to_client"), eq(auditLogs.targetId, w.versionId)));
    expect(audits).toMatchObject([
      { actorUserId: ids.pm, targetType: "version", metadata: { requestId: request!.id, clients: 1, guests: 1, shareLinkId: link!.id, linkReused: false } },
    ]);
    const events = await sentEvents(request!.id);
    expect(events.map((event) => event.payload)).toEqual([
      {
        requestId: request!.id, versionId: w.versionId, deliverableId: w.deliverableId, projectId: "project-a", shareLinkId: link!.id,
        guestSeatIds: seats.filter((seat) => seat.guestEmail).map((seat) => seat.id),
      },
    ]);

    // The link opens, and the guest it was made for is seated behind it.
    const guest = new Browser();
    expect((await guest.enter(tokenOf(body.shareLink.url), { name: "Gina", email: GINA })).statusCode).toBe(200);
    expect(json(await guest.view(tokenOf(body.shareLink.url))).versions).toHaveLength(1);
  });

  it("makes no link when nobody outside is asked", async () => {
    const w = await approved();
    const response = await send("owner", w.versionId);
    expect([response.statusCode, json(response).shareLink]).toEqual([201, null]);
    expect(await linksOf(w.deliverableId)).toEqual([]);
    expect((await sentEvents(json(response).reviewRequest.id))[0]!.payload).toMatchObject({ shareLinkId: null, guestSeatIds: [] });
  });

  it("answers a repeated request with the same link, and stores no token", async () => {
    const w = await approved();
    const key = randomUUID();
    const body = { guestEmails: [GINA], expectedRowVersion: 0 };
    const first = await send("pm", w.versionId, body, key);
    const again = await send("pm", w.versionId, body, key);
    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(json(again)).toEqual(json(first));
    expect(await linksOf(w.deliverableId)).toHaveLength(1);

    const token = tokenOf(json(first).shareLink.url);
    const [stored] = await handle.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key));
    expect(stored!.responseStatus).toBe(201);
    expect(JSON.stringify(stored!.responseBody)).not.toContain(token);
    const requestId = json(first).reviewRequest.id as string;
    const written = [await sentEvents(requestId), await handle.db.select().from(auditLogs), await linksOf(w.deliverableId)];
    expect(JSON.stringify(written, (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value))).not.toContain(token);
  });

  it("needs a recipient, and a version that was approved inside", async () => {
    const w = await approved();
    const none = await send("pm", w.versionId, {});
    expect([...codeOf(none), json(none).message]).toEqual([422, "CLIENT_RECIPIENT_REQUIRED", "Choose a client contact or add an email address."]);

    const draft = await world();
    expect(codeOf(await send("pm", draft.versionId))).toEqual([409, "INVALID_TRANSITION"]);
    expect(codeOf(await send("pm", w.versionId, { clientUserIds: [ids.client], expectedRowVersion: 7 }))).toEqual([409, "STALE_RESOURCE"]);
    expect(codeOf(await send("pm", w.versionId, { clientUserIds: [ids.client] }, null))).toEqual([400, "IDEMPOTENCY_KEY_REQUIRED"]);
    const past = { guestEmails: [GINA], link: { expiresAt: "2020-01-01T00:00:00.000Z" } };
    expect((await send("pm", w.versionId, past)).statusCode).toBe(400);
    expect((await send("pm", w.versionId, { guestEmails: Array.from({ length: 11 }, (_, n) => `g${n}@client.test`) })).statusCode).toBe(400);
  });

  it("undoes everything when the last step fails", async () => {
    const w = await approved();
    const before = [await versionRow(w.versionId), await deliverableRow(w.deliverableId), await category(w.taskId)];
    await ownerPool().query(`CREATE FUNCTION refuse_sent() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$;
      CREATE TRIGGER refuse_sent BEFORE INSERT ON outbox_events FOR EACH ROW WHEN (NEW.type = 'delivery.sent_to_client') EXECUTE FUNCTION refuse_sent()`);
    try {
      expect((await send("pm", w.versionId, { clientUserIds: [ids.client], guestEmails: [GINA] })).statusCode).toBe(500);
    } finally {
      await ownerPool().query("DROP TRIGGER refuse_sent ON outbox_events; DROP FUNCTION refuse_sent()");
    }
    expect([await versionRow(w.versionId), await deliverableRow(w.deliverableId), await category(w.taskId)]).toEqual(before);
    expect([await requestsOf(w.versionId), await linksOf(w.deliverableId)]).toEqual([[], []]);
    expect(await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, w.versionId))).toEqual([]);
    const events = await handle.db.select().from(outboxEvents);
    expect(events.filter((event) => JSON.stringify(event.payload).includes(w.versionId))).toEqual([]);
  });

  it("answers a retry as before, though the link has ended or its key is gone since", async () => {
    const w = await approved();
    const key = randomUUID();
    const body = { guestEmails: [GINA], expectedRowVersion: 0, link: { expiresAt: new Date(Date.now() + 2500).toISOString() } };
    const first = await send("pm", w.versionId, body, key);
    expect(first.statusCode, first.body).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 2600));
    const late = await send("pm", w.versionId, body, key);
    expect([late.statusCode, json(late)]).toEqual([201, json(first)]);

    const [stored] = await handle.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key));
    const answer = stored!.responseBody as { shareLink: object };
    await handle.db.update(idempotencyKeys).set({ responseBody: { ...answer, shareLink: { ...answer.shareLink, tokenKeyId: "retired" } } }).where(eq(idempotencyKeys.key, key));
    const retired = await send("pm", w.versionId, body, key);
    expect([retired.statusCode, json(retired).shareLink]).toEqual([201, { ...json(first).shareLink, url: null }]);
  });

  it("keeps no hash of the request that a passcode could be guessed from, and knows another passcode for another request", async () => {
    const plainHash = (versionId: string, link: object) => {
      const body = { clientUserIds: [], expectedRowVersion: 0, guestEmails: [GINA], link };
      return sha256(JSON.stringify(["POST", "/api/v1/workspace/videos/versions/:versionId/send-to-client", { versionId }, body]));
    };
    const storedHash = async (key: string) => (await handle.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key)))[0]!.requestHash;
    const rights = { canComment: true, canDownload: false };
    const [open, closed] = [await approved(), await approved()];
    const [openKey, closedKey] = [randomUUID(), randomUUID()];
    await send("pm", open.versionId, { guestEmails: [GINA], expectedRowVersion: 0 }, openKey);
    expect(await storedHash(openKey)).toBe(plainHash(open.versionId, rights));

    const go = (passcode: string) => send("pm", closed.versionId, { guestEmails: [GINA], expectedRowVersion: 0, link: { passcode } }, closedKey);
    const first = await go("4321");
    expect(first.statusCode, first.body).toBe(201);
    expect(await storedHash(closedKey)).not.toBe(plainHash(closed.versionId, { ...rights, passcode: "4321" }));
    expect(json(await go("4321"))).toEqual(json(first));
    expect(codeOf(await go("4322"))).toEqual([422, "IDEMPOTENCY_KEY_REUSED"]);
  });

  it("refuses an archived video, and one in an archived project", async () => {
    const w = await approved();
    await handle.db.update(deliverables).set({ isArchived: true }).where(eq(deliverables.id, w.deliverableId));
    expect(codeOf(await send("pm", w.versionId, { guestEmails: [GINA] }))).toEqual([409, "DELIVERABLE_ARCHIVED"]);
    await handle.db.update(deliverables).set({ isArchived: false }).where(eq(deliverables.id, w.deliverableId));
    const [project] = await handle.db.select().from(projects).where(eq(projects.id, "project-a"));
    await handle.db.update(projects).set({ status: "archived" }).where(eq(projects.id, "project-a"));
    try {
      const refused = await send("pm", w.versionId, { guestEmails: [GINA] });
      expect([...codeOf(refused), json(refused).message]).toEqual([409, "INVALID_TRANSITION", "This project is archived."]);
    } finally {
      await handle.db.update(projects).set({ status: project!.status }).where(eq(projects.id, "project-a"));
    }
    expect([await requestsOf(w.versionId), await linksOf(w.deliverableId), (await versionRow(w.versionId)).isClientVisible]).toEqual([[], [], false]);
  });

  it("undoes everything when one seat is refused", async () => {
    const w = await approved();
    const before = await versionRow(w.versionId);
    const refused = await send("pm", w.versionId, { clientUserIds: [ids.client, ids.editor], guestEmails: [GINA] });
    expect(codeOf(refused)).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    expect(await versionRow(w.versionId)).toEqual(before);
    expect([await requestsOf(w.versionId), await linksOf(w.deliverableId)]).toEqual([[], []]);
    const audits = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, w.versionId));
    expect(audits).toEqual([]);
  });

  it("is for owners and project managers", async () => {
    const w = await approved();
    expect(codeOf(await send("editor", w.versionId))).toEqual([403, "FORBIDDEN"]);
    // A scriptwriter sees no video at all.
    expect(codeOf(await send("writer", w.versionId))).toEqual([404, "NOT_FOUND"]);
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      const refused = await send("pm", w.versionId);
      expect([refused.statusCode, json(refused).reason]).toEqual([403, "read_only"]);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
    // The client cannot see it yet.
    expect((await send("client", w.versionId)).statusCode).toBe(404);
    expect(await requestsOf(w.versionId)).toEqual([]);
  });

  it("can send a version the client already sees, once its review was cancelled", async () => {
    const w = await approved();
    const first = await send("pm", w.versionId, { guestEmails: [GINA] });
    const { id: requestId, rowVersion } = json(first).reviewRequest;
    expect((await as("pm", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: rowVersion })).statusCode).toBe(200);
    const second = await send("pm", w.versionId, { guestEmails: [GINA] });
    expect(second.statusCode, second.body).toBe(201);
    expect(json(second).shareLink).toEqual({ ...json(first).shareLink, reused: true });
  });
});

describe("reusing a link", () => {
  const SAME = { canApprove: true, canComment: true, canDownload: false, projectId: "project-a" };
  const CASES: [string, Partial<typeof shareLinks.$inferInsert>, boolean][] = [
    ["the same", {}, true],
    ["its token cannot be written again", { tokenKeyId: null }, false],
    ["revoked", { status: "revoked", revokedAt: new Date() }, false],
    ["expired", { expiresAt: new Date(Date.now() - 1000) }, false],
    ["one that ends, when none was asked to", { expiresAt: new Date(Date.now() + 86_400_000) }, false],
    ["with a passcode nobody would be told of", { passcodeHash: "x", passcodeAlgo: "argon2id" }, false],
    ["a presentation", { mode: "presentation" }, false],
    ["may not approve", { canApprove: false }, false],
    ["may not comment", { canComment: false }, false],
    ["may download", { canDownload: true }, false],
    ["of the whole project", { scopeType: "project", deliverableId: null }, false],
  ];
  it.each(CASES)("%s", async (_what, over, reused) => {
    const w = await approved();
    const tokenKeyId = loadShareTokens().currentKeyId;
    const existing = await makeLink({ deliverableId: w.deliverableId, tokenKeyId, ...SAME, ...over });
    const response = await send("pm", w.versionId, { guestEmails: [GINA] });
    expect(response.statusCode, response.body).toBe(201);
    expect(json(response).shareLink.reused).toBe(reused);
    expect(json(response).shareLink.id === existing.id).toBe(reused);
  });

  it("finds the one it can write again behind a newer one it cannot", async () => {
    const w = await approved();
    const older = await makeLink({ deliverableId: w.deliverableId, tokenKeyId: loadShareTokens().currentKeyId, ...SAME, createdAt: new Date(Date.now() - 60_000) });
    await makeLink({ deliverableId: w.deliverableId, tokenKeyId: null, ...SAME });
    const response = await send("pm", w.versionId, { guestEmails: [GINA] });
    expect(response.statusCode, response.body).toBe(201);
    expect(json(response).shareLink).toMatchObject({ id: older.id, reused: true });
  });

  it("never when a passcode is asked for", async () => {
    const w = await approved();
    const first = await send("pm", w.versionId, { guestEmails: [GINA], link: { passcode: "4321" } });
    const { id: requestId, rowVersion } = json(first).reviewRequest;
    await as("pm", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: rowVersion });
    const second = await send("pm", w.versionId, { guestEmails: [GINA], link: { passcode: "4321" } });
    expect(json(second).shareLink.reused).toBe(false);
    const links = await linksOf(w.deliverableId);
    expect(links).toHaveLength(2);
    for (const link of links) expect(link.passcodeHash).toMatch(/^\$argon2id\$/);
  });
});

describe("races", () => {
  it("two sends of one version: one request, one link, and the other is told", async () => {
    const w = await approved();
    const go = () => send("pm", w.versionId, { guestEmails: [GINA], expectedRowVersion: 0 });
    const both = await inOrder({ table: "deliverables", id: w.deliverableId }, go, go);
    expect(both.map(codeOf)).toEqual([[201, undefined], [409, "REQUEST_ALREADY_OPEN"]]);
    expect(await requestsOf(w.versionId)).toHaveLength(1);
    expect(await linksOf(w.deliverableId)).toHaveLength(1);
  });

  it.each([["the send", true], ["the revoke", false]])("a send that reuses a link, and its revoke, %s first", async (_who, sendFirst) => {
    const w = await approved();
    const first = await send("pm", w.versionId, { guestEmails: [GINA] });
    const { id: requestId, rowVersion } = json(first).reviewRequest;
    await as("pm", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: rowVersion });
    const linkId = json(first).shareLink.id as string;
    const again = () => send("pm", w.versionId, { guestEmails: [GINA] });
    const revoke = () => as("pm", "DELETE", `/share-links/${linkId}`, { expectedRowVersion: 0 });
    const held = { table: "share_links", id: linkId } as const;
    const [sent, revoked] = sendFirst ? await inOrder(held, again, revoke) : (await inOrder(held, revoke, again)).reverse();
    expect([sent!.statusCode, revoked!.statusCode], sent!.body).toEqual([201, 200]);
    expect(json(sent!).shareLink.reused).toBe(sendFirst);
  });

  it.each([["the send", true], ["the archive", false]])("a send and the archive of its video, %s first", async (_who, sendFirst) => {
    const w = await approved();
    const go = () => send("pm", w.versionId, { guestEmails: [GINA], expectedRowVersion: 0 });
    const { rowVersion } = await deliverableRow(w.deliverableId);
    const archive = () => as("pm", "POST", `/videos/assets/${w.deliverableId}/archive`, { expectedRowVersion: rowVersion });
    const held = { table: "deliverables", id: w.deliverableId } as const;
    if (sendFirst) {
      const [sent, archived] = await inOrder(held, go, archive);
      // The send changed the video, so the archive is told its copy is old.
      expect([sent.statusCode, codeOf(archived)]).toEqual([201, [409, "STALE_RESOURCE"]]);
    } else {
      const [archived, sent] = await inOrder(held, archive, go);
      expect([archived.statusCode, codeOf(sent)]).toEqual([200, [409, "DELIVERABLE_ARCHIVED"]]);
      expect(await linksOf(w.deliverableId)).toEqual([]);
    }
  });

  it.each([["the send", true], ["the delete", false]])("a send and the delete of its video, %s first", async (_who, sendFirst) => {
    const w = await approved();
    const go = () => send("pm", w.versionId, { guestEmails: [GINA], expectedRowVersion: 0 });
    const remove = () => as("pm", "DELETE", `/videos/assets/${w.deliverableId}`);
    const held = { table: "deliverables", id: w.deliverableId } as const;
    const [sent, removed] = sendFirst ? await inOrder(held, go, remove) : (await inOrder(held, remove, go)).reverse();
    expect([sent!.statusCode, removed!.statusCode], `${sent!.body} ${removed!.body}`).toEqual(sendFirst ? [201, 403] : [404, 200]);
    // Reviewed work is archived, never deleted.
    if (sendFirst) expect(json(removed!).reason).toBe("state");
    expect(await linksOf(w.deliverableId)).toHaveLength(sendFirst ? 1 : 0);
  });

  it.each([["the send", true], ["the newer version", false]])("a send and a newer version that becomes current, %s first", async (_who, sendFirst) => {
    const w = await approved();
    const next = randomUUID();
    await handle.db.insert(versions).values({
      id: next, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4", uploadedBy: ids.editor, processingStatus: "processing",
    });
    const ready = () => markVersionReady(createRepository(handle.db).systemScope("a", "test"), { versionId: next });
    const go = () => send("pm", w.versionId, { guestEmails: [GINA], expectedRowVersion: 0 });
    const held = { table: "deliverables", id: w.deliverableId } as const;
    const sent = sendFirst ? (await inOrder(held, go, ready))[0] : (await inOrder(held, ready, go))[1];
    if (sendFirst) expect(sent.statusCode, sent.body).toBe(201);
    else expect(sent.statusCode, sent.body).toBe(409);
    const requests = await requestsOf(w.versionId);
    expect(requests.map((request) => request.status)).toEqual(sendFirst ? ["superseded"] : []);
    expect(await linksOf(w.deliverableId)).toHaveLength(sendFirst ? 1 : 0);
    expect(await requestsOf(next)).toEqual([]);
  });
});

describe("the Edited list", () => {
  const row = async (deliverableId: string) => {
    const all = json(await as("pm", "GET", "/projects/project-a/edited?limit=100")).items as { deliverableId: string; status: object }[];
    return all.find((item) => item.deliverableId === deliverableId)!.status;
  };
  const listed = async (status: string, deliverableId: string) => {
    const page = await as("pm", "GET", `/projects/project-a/edited?limit=100&status=${status}`);
    expect(page.statusCode, page.body).toBe(200);
    return (json(page).items as { deliverableId: string }[]).some((item) => item.deliverableId === deliverableId);
  };

  it("says Ready to send between the studio's approval and the client's review", async () => {
    const w = await approved();
    expect(await row(w.deliverableId)).toEqual({ source: "review", key: "ready_to_send", label: "Ready to send" });
    expect([await listed("ready_to_send", w.deliverableId), await listed("in_progress", w.deliverableId)]).toEqual([true, false]);

    expect((await send("pm", w.versionId)).statusCode).toBe(201);
    expect(await category(w.taskId)).toBe("in_review");
    expect(await row(w.deliverableId)).toMatchObject({ source: "task", key: "in_review" });
    expect([await listed("ready_to_send", w.deliverableId), await listed("in_review", w.deliverableId)]).toEqual([false, true]);
  });
});

describe("making a link by hand", () => {
  it("refuses a scope with nothing the client may see", async () => {
    const w = await approved();
    const refused = await as("pm", "POST", "/share-links", { scope: "video", assetId: w.deliverableId });
    expect([...codeOf(refused), json(refused).message]).toEqual([
      422, "EMPTY_SCOPE", "Nothing here is visible to the client yet. Share a version with the client first.",
    ]);
    const folder = await as("pm", "POST", "/share-links", { scope: "folder", projectId: "project-a", folderName: "No such folder" });
    expect(codeOf(folder)).toEqual([422, "EMPTY_SCOPE"]);
    await handle.db.update(versions).set({ isClientVisible: true }).where(eq(versions.id, w.versionId));
    const made = await as("pm", "POST", "/share-links", { scope: "video", assetId: w.deliverableId });
    expect(made.statusCode, made.body).toBe(201);
    const [link] = await linksOf(w.deliverableId);
    expect(link!.tokenHash).toBe(sha256(json(made).token));
    expect(link!.tokenKeyId).not.toBeNull();
  });
});
