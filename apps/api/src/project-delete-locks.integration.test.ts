/**
 * Whatever may write a row that names a project takes the project first, as its
 * delete does (MASTER §5). Taken last, through a foreign key, the two would wait
 * for each other and one would answer 500.
 */
import { randomUUID } from "node:crypto";
import {
  and, deliverables, editorCompensationProfiles, editorLedgerEntries, eq, projectMemberAssignments, projects, shareLinks, versions,
  workspaceMembers, workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { as, category, decide, deliverableRow, ids, open, requestRow, startReviewsHarness, stopHarness, world } from "../test/reviews-harness.js";

beforeAll(async () => {
  await startReviewsHarness();
  await handle.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
  // The delete locks the project's members first; with none, the project is where the two meet.
  await handle.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.projectId, "project-a"));
}, 90_000);
afterAll(stopHarness);

const paid = (rateMode: "per_task" | "per_deliverable") =>
  handle.db
    .insert(editorCompensationProfiles)
    .values({ id: randomUUID(), workspaceId: "a", userId: ids.editor, rateMode, rateCents: 5000 })
    .onConflictDoUpdate({ target: [editorCompensationProfiles.workspaceId, editorCompensationProfiles.userId], set: { rateMode, rateCents: 5000 } });
const deleteProject = (id = "project-a") => as("pm", "DELETE", `/projects/${id}`);

describe("a command that may pay, and a delete of the project", () => {
  it("naming who is paid for approved work", async () => {
    await paid("per_deliverable");
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    await handle.db.update(deliverables).set({ payableEditorId: null }).where(eq(deliverables.id, w.deliverableId));
    expect((await decide("pm", requestId)).statusCode).toBe(201);
    const final = await open(w, "pm", { stage: "client", isFinal: true, reviewers: [{ userId: ids.client }] });
    expect((await decide("client", final)).statusCode).toBe(201);
    const { rowVersion } = await deliverableRow(w.deliverableId);

    const [named, deleted] = await inOrder(
      { table: "deliverables", id: w.deliverableId },
      () => as("pm", "PUT", `/deliverables/${w.deliverableId}/payable-editor`, { userId: ids.editor, expectedRowVersion: rowVersion }),
      deleteProject,
    );
    expect([named.statusCode, deleted.statusCode], named.body + deleted.body).toEqual([200, 409]);
    expect(await handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.deliverableId, w.deliverableId))).toHaveLength(1);
  });

  it("archiving the last video of a task that was not approved", async () => {
    await paid("per_task");
    const w = await world();
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.owner }] });
    const other = randomUUID();
    await handle.db.insert(deliverables).values({ id: other, workspaceId: "a", projectId: "project-a", taskId: w.taskId, name: "Teaser" });
    await handle.db.insert(versions).values({ id: randomUUID(), workspaceId: "a", deliverableId: other, versionNumber: 1, originalKey: "a/t.mp4", uploadedBy: ids.editor, processingStatus: "ready" });
    expect((await decide("owner", requestId)).statusCode).toBe(201);
    expect(await category(w.taskId)).not.toBe("approved");

    const [archived, deleted] = await inOrder(
      { table: "deliverables", id: other },
      () => as("pm", "POST", `/videos/assets/${other}/archive`, { expectedRowVersion: 0 }),
      deleteProject,
    );
    expect([archived.statusCode, deleted.statusCode], archived.body + deleted.body).toEqual([200, 409]);
    expect(await category(w.taskId)).toBe("approved");
    expect(await handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.taskId, w.taskId))).toHaveLength(1);
  });

  it("a demotion that closes a review which waited for that person", async () => {
    await paid("per_deliverable");
    const w = await world();
    await handle.db.update(deliverables).set({ payableEditorId: ids.editor }).where(eq(deliverables.id, w.deliverableId));
    const requestId = await open(w, "pm", { rule: "all", isFinal: true, reviewers: [{ userId: ids.owner }, { userId: ids.pm2 }] });
    expect((await decide("owner", requestId)).statusCode).toBe(201);

    const [demoted, deleted] = await inOrder(
      { table: "deliverables", id: w.deliverableId },
      () => as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" }),
      deleteProject,
    );
    await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(and(eq(workspaceMembers.id, "m-pm2"), eq(workspaceMembers.workspaceId, "a")));
    expect([demoted.statusCode, deleted.statusCode], demoted.body + deleted.body).toEqual([200, 409]);
    expect((await requestRow(requestId)).status).toBe("approved");
  });
});

describe("a new share link, and a delete of the project", () => {
  it.each([["the link", true], ["the delete", false]])("%s first", async (_what, linkFirst) => {
    const [projectId, deliverableId] = [randomUUID(), randomUUID()];
    await handle.db.insert(projects).values({ id: projectId, workspaceId: "a", name: `Gone ${projectId}`, clientId: "client-a" });
    await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId, name: "Cut" });
    await handle.db.insert(versions).values({
      id: randomUUID(), workspaceId: "a", deliverableId, versionNumber: 1, originalKey: "a/cut.mp4", uploadedBy: ids.editor, processingStatus: "ready", isClientVisible: true,
    });
    const link = () => as("pm", "POST", "/share-links", { scope: "video", assetId: deliverableId });
    const remove = () => deleteProject(projectId);
    const held = { table: "projects", id: projectId } as const;
    const [linked, deleted] = linkFirst ? await inOrder(held, link, remove) : (await inOrder(held, remove, link)).reverse();
    expect([linked!.statusCode, deleted!.statusCode], linked!.body + deleted!.body).toEqual([linkFirst ? 201 : 404, 200]);
    // The delete marks the project: a link made first stays for a restore, one made after never is.
    const links = await handle.db.select().from(shareLinks).where(eq(shareLinks.deliverableId, deliverableId));
    expect(links).toHaveLength(linkFirst ? 1 : 0);
  });
});
