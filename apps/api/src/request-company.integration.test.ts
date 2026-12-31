/** A project that moved to another company: what was asked of the old one stays with it. */
import { clientProjectAccess, clients, eq, generateId, reviewRequests, versions, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";
import { as, ids, json, open, startReviewsHarness, stopHarness, world } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

const MESSAGE = "For company A only";
const move = async (clientId: string) => expect((await as("pm", "PATCH", "/projects/project-a", { clientId })).statusCode).toBe(200);

beforeAll(async () => {
  await handle.db.insert(clients).values({ id: "client-a2", workspaceId: "a", name: "Company A2" });
  await handle.db.update(workspaceMembers).set({ clientId: "client-a2" }).where(eq(workspaceMembers.id, "m-client2"));
});
beforeEach(() => move("client-a"));

/** A request open with company A, seating its contact and a guest; then the project is A2's. */
async function asked() {
  const w = await world();
  await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
  const requestId = await open(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }, { guestEmail: "gina@client.test" }], message: MESSAGE } as never);
  const link = await makeLink({ deliverableId: w.deliverableId });
  const moveAway = async () => {
    await move("client-a2");
    await handle.db
      .insert(clientProjectAccess)
      .values({ id: generateId(), workspaceId: "a", clientId: "client-a2", memberId: "m-client2", projectId: "project-a" })
      .onConflictDoNothing();
  };
  return { ...w, requestId, token: link.token, moveAway };
}

const read = (who: "client" | "client2", versionId: string) =>
  Promise.all([`/videos/versions/${versionId}`, "/portal"].map((url) => as(who, "GET", url)));
const statusOnPortal = (answer: { json: () => unknown }, deliverableId: string) =>
  (json(answer).deliverables as { id: string; status: string }[]).find((row) => row.id === deliverableId)!.status;

describe("an open client request after the project moves", () => {
  it("is stamped with the company it was asked of", async () => {
    const w = await asked();
    const [row] = await handle.db.select().from(reviewRequests).where(eq(reviewRequests.id, w.requestId));
    expect(row!.clientId).toBe("client-a");
  });

  it("is not read by the new company's client, nor counted in their status", async () => {
    const w = await asked();
    // The control: the company that was asked reads it on both.
    const theirs = await read("client", w.versionId);
    for (const answer of theirs) expect(answer.body).toContain(MESSAGE);
    expect(statusOnPortal(theirs[1]!, w.deliverableId)).toBe("awaiting_review");

    await w.moveAway();
    const [version, portal] = await read("client2", w.versionId);
    for (const answer of [version!, portal!]) {
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.body).not.toContain(MESSAGE);
      expect(answer.body).not.toContain(w.requestId);
    }
    expect(json(version!).version.reviewStatus).toBe("in_preparation");
    expect(statusOnPortal(portal!, w.deliverableId)).toBe("in_preparation");
  });

  it("is not read by a guest once the project is the other company's", async () => {
    const w = await asked();
    const browser = new Browser();
    expect((await browser.enter(w.token, { name: "Gina", email: "gina@client.test" })).statusCode).toBe(200);
    expect((await browser.view(w.token)).body).toContain(MESSAGE);
    await w.moveAway();
    const after = await browser.view(w.token);
    expect(after.statusCode, after.body).toBe(200);
    expect(after.body).not.toContain(MESSAGE);
    expect(after.body).not.toContain("awaiting_review");
  });
});
