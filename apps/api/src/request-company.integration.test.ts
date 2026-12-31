/** A project that moved to another company: what was asked of the old one stays with it. */
import { clientProjectAccess, clients, eq, generateId, workspaceMembers, versions } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, ids, open, startReviewsHarness, stopHarness, world } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

const MESSAGE = "For company A only";

describe("an open client request after the project moves", () => {
  it("is not read by the new company's client on the version or the portal", async () => {
    const w = await world();
    await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
    await open(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }], message: MESSAGE } as never);
    const read = async (who: "client" | "client2") =>
      Promise.all([`/videos/versions/${w.versionId}`, "/portal"].map((url) => as(who, "GET", url)));
    // The control: the company that was asked reads it on both.
    for (const answer of await read("client")) expect(answer.body).toContain(MESSAGE);

    await handle.db.insert(clients).values({ id: "client-a2", workspaceId: "a", name: "Company B" });
    await handle.db.update(workspaceMembers).set({ clientId: "client-a2" }).where(eq(workspaceMembers.id, "m-client2"));
    expect((await as("pm", "PATCH", "/projects/project-a", { clientId: "client-a2" })).statusCode).toBe(200);
    await handle.db.insert(clientProjectAccess).values({ id: generateId(), workspaceId: "a", clientId: "client-a2", memberId: "m-client2", projectId: "project-a" });

    for (const answer of await read("client2")) {
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.body).not.toContain(MESSAGE);
    }
  });
});
