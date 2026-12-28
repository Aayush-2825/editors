/**
 * A6: demotion races, concurrent review work, and lock ordering (ARCHITECTURE §6.6).
 */
import { markVersionReady } from "@repo/commands";
import { isNull, and, createRepository } from "@repo/db";
import {
  clientProjectAccess,
  clients,
  deliverables,
  eq,
  generateId,
  inArray,
  projectMemberAssignments,
  projects,
  reviewRequestReviewers,
  reviewRequests,
  scriptVersions,
  storyboardVersions,
  tasks,
  users,
  versions,
  waitForLockWaits,
  workspaceMembers,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, app, handle } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import {
  as,
  cookies,
  decide,
  deliverableRow,
  HEADERS,
  ids,
  json,
  requestRow,
  startReviewsHarness,
  stopHarness,
  versionRow,
  world,
  type Who,
} from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

describe("a seat cannot be given to someone being demoted", () => {
  it("request review waits for an uncommitted demotion and then refuses the seat", async () => {
    const w = await world();
    const version = await versionRow(w.versionId);
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE workspace_members SET role = 'editor' WHERE id = 'm-pm2'");
      let settled = false;
      const pending = as("editor", "POST", `/videos/versions/${w.versionId}/review-requests`, {
        stage: "internal",
        reviewers: [{ userId: ids.pm2 }],
        expectedRowVersion: version.rowVersion,
      }).then((response) => {
        settled = true;
        return response;
      });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(settled, "the request must wait on the member row").toBe(false);
      await client.query("COMMIT");
      const response = await pending;
      expect([response.statusCode, json(response).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
      expect(await handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, w.versionId))).toHaveLength(0);
    } finally {
      client.release();
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
    }
  });

  it("racing request review against a real demotion never leaves an eligible-looking seat", async () => {
    for (let round = 0; round < 3; round++) {
      const w = await world();
      const version = await versionRow(w.versionId);
      const [asked, demoted] = await Promise.all([
        as("editor", "POST", `/videos/versions/${w.versionId}/review-requests`, {
          stage: "internal",
          reviewers: [{ userId: ids.pm2 }, { userId: ids.pm }],
          expectedRowVersion: version.rowVersion,
        }),
        as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" }),
      ]);
      expect(demoted.statusCode, demoted.body).toBe(200);
      if (asked.statusCode !== 201) expect([asked.statusCode, json(asked).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
      else {
        const seat = (await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, json(asked).reviewRequest.id)))
          .find((row) => row.userId === ids.pm2)!;
        expect(seat.state).toBe("ineligible");
      }
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
    }
  });
});

describe("concurrent review work", () => {
  /** Two deliverables of one task, each with an open ALL request seating pm and pm2. */
  async function twoOnOneTask() {
    const taskId = generateId();
    await handle.db.insert(tasks).values({
      id: taskId, workspaceId: "a", projectId: "project-a", statusId: "status-a-in_review", assigneeId: ids.editor, title: "Pair",
    });
    const made: { versionId: string; requestId: string }[] = [];
    for (const name of ["A", "B"]) {
      const deliverableId = generateId();
      const versionId = generateId();
      await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId: "project-a", taskId, name, createdById: ids.editor });
      await handle.db.insert(versions).values({
        id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: `a/${name}.mp4`,
        uploadedBy: ids.editor, processingStatus: "ready", reviewStatus: "in_review",
      });
      await handle.db.update(deliverables).set({ currentVersionId: versionId, status: "in_review" }).where(eq(deliverables.id, deliverableId));
      const requestId = generateId();
      await handle.db.insert(reviewRequests).values({
        id: requestId, workspaceId: "a", projectId: "project-a", deliverableId, versionId,
        stage: "internal", rule: "all", statusBefore: "draft", requestedBy: ids.editor,
      });
      await handle.db.insert(reviewRequestReviewers).values([
        { id: generateId(), workspaceId: "a", requestId, userId: ids.pm, guestEmail: null },
        { id: generateId(), workspaceId: "a", requestId, userId: ids.pm2, guestEmail: null },
      ]);
      made.push({ versionId, requestId });
    }
    return { taskId, made };
  }

  it("a demotion that reconciles two deliverables of one task does not deadlock with a decision on one of them", async () => {
    for (let round = 0; round < 4; round++) {
      const { made } = await twoOnOneTask();
      const [demoted, decided] = await Promise.all([
        as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" }),
        decide("pm", made[1]!.requestId),
      ]);
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
      expect(demoted.statusCode, demoted.body).toBe(200);
      expect(decided.statusCode, decided.body).toBe(201);
      for (const { requestId } of made) {
        const seat = (await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId)))
          .find((row) => row.userId === ids.pm2)!;
        expect(seat.state).toBe("ineligible");
      }
    }
  });

  it("two versions becoming ready at once leave the newest current and the older superseded", async () => {
    const w = await world();
    const repo = createRepository(handle.db).systemScope("a", "test: concurrent ready");
    const [v2, v3] = [generateId(), generateId()];
    for (const [id, n] of [[v2, 2], [v3, 3]] as const) {
      await handle.db.insert(versions).values({
        id, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: n, originalKey: `a/${n}.mp4`,
        uploadedBy: ids.editor, processingStatus: "processing",
      });
    }
    const results = await Promise.all([markVersionReady(repo, { versionId: v2 }), markVersionReady(repo, { versionId: v3 })]);
    expect(results).toEqual(["ready", "ready"]);
    expect((await deliverableRow(w.deliverableId)).currentVersionId).toBe(v3);
    expect((await versionRow(v2)).reviewStatus).toBe("superseded");
    expect((await versionRow(w.versionId)).reviewStatus).toBe("superseded");
    expect((await versionRow(v3)).reviewStatus).toBe("draft");
  });
});

describe("one lock order (ARCHITECTURE §6.6)", () => {
  beforeAll(() => analyzeTestDatabase());

  /**
   * Two deliverables of one task. The first has an open request seating pm2 (and pm);
   * the second has a ready version and, when asked, an open request seating pm.
   */
  async function seatedPair(options: { secondOpen?: boolean; holder?: Who } = {}) {
    const holder = options.holder ?? "pm2";
    const taskId = generateId();
    await handle.db.insert(tasks).values({
      id: taskId, workspaceId: "a", projectId: "project-a", statusId: "status-a-in_review", assigneeId: ids.editor, title: "Pair",
    });
    const made: { deliverableId: string; versionId: string; requestId: string | null }[] = [];
    for (const [index, name] of ["A", "B"].entries()) {
      const deliverableId = generateId();
      const versionId = generateId();
      const open = index === 0 || options.secondOpen === true;
      await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId: "project-a", taskId, name, createdById: ids.editor });
      await handle.db.insert(versions).values({
        id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: `a/${name}.mp4`,
        uploadedBy: ids.editor, processingStatus: "ready", reviewStatus: open ? "in_review" : "draft",
      });
      await handle.db.update(deliverables).set({ currentVersionId: versionId, status: open ? "in_review" : "draft" }).where(eq(deliverables.id, deliverableId));
      let requestId: string | null = null;
      if (open) {
        requestId = generateId();
        await handle.db.insert(reviewRequests).values({
          id: requestId, workspaceId: "a", projectId: "project-a", deliverableId, versionId,
          stage: "internal", rule: "any", statusBefore: "draft", requestedBy: ids.editor,
        });
        await handle.db.insert(reviewRequestReviewers).values(
          (index === 0 ? [holder, "pm"] as const : (["pm"] as const)).map((who) => ({
            id: generateId(), workspaceId: "a", requestId: requestId!, userId: ids[who], guestEmail: null,
          })),
        );
      }
      made.push({ deliverableId, versionId, requestId });
    }
    return { taskId, first: made[0]!, second: made[1]! };
  }

  const seatState = async (requestId: string, who: Who) =>
    (await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId))).find((row) => row.userId === ids[who])?.state;

  const askReview = async (versionId: string, reviewers: Who[]) =>
    as("owner", "POST", `/videos/versions/${versionId}/review-requests`, {
      stage: "internal",
      reviewers: reviewers.map((who) => ({ userId: ids[who] })),
      expectedRowVersion: (await versionRow(versionId)).rowVersion,
    });

  const amend = async (requestId: string, add: Who[]) =>
    as("owner", "PATCH", `/review-requests/${requestId}/reviewers`, {
      add: add.map((who) => ({ userId: ids[who] })),
      expectedRowVersion: (await requestRow(requestId)).rowVersion,
    }, null);

  const settle = <T extends { statusCode: number }>(response: Promise<T>) => {
    const state = { settled: false };
    return { state, done: response.then((value) => ((state.settled = true), value)) };
  };

  /** A demotion in flight: the member row is held and the task is wanted next, as reconcile does. */
  async function demotionWantingTask(taskId: string, whileHeld: () => Promise<void>) {
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("UPDATE workspace_members SET role = 'editor', permission_epoch = permission_epoch + 1 WHERE id = 'm-pm2'");
      await whileHeld();
      await client.query("SELECT id FROM tasks WHERE id = $1 FOR UPDATE", [taskId]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }
  const restorePm2 = () => handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));

  it("request review takes the seat users' rows before the deliverable chain: no deadlock with a demotion", async () => {
    const pair = await seatedPair();
    let pending!: ReturnType<typeof askReview>;
    await demotionWantingTask(pair.taskId, async () => {
      pending = askReview(pair.second.versionId, ["pm2", "pm"]);
      await waitForLockWaits(handle.pool, 1);
    });
    const asked = await pending;
    await restorePm2();
    expect([asked.statusCode, json(asked).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    expect(await handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, pair.second.versionId))).toHaveLength(0);
  });

  it("amend takes the seat users' rows before the deliverable chain: no deadlock with a demotion", async () => {
    const pair = await seatedPair({ secondOpen: true });
    let pending!: ReturnType<typeof amend>;
    await demotionWantingTask(pair.taskId, async () => {
      pending = amend(pair.second.requestId!, ["pm2"]);
      await waitForLockWaits(handle.pool, 1);
    });
    const response = await pending;
    await restorePm2();
    expect([response.statusCode, json(response).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    expect(await seatState(pair.second.requestId!, "pm2")).toBeUndefined();
  });

  it.each([
    ["request review", async (pair: Awaited<ReturnType<typeof seatedPair>>) => askReview(pair.second.versionId, ["pm2", "pm"]), false],
    ["amend", async (pair: Awaited<ReturnType<typeof seatedPair>>) => amend(pair.second.requestId!, ["pm2"]), true],
  ] as const)("%s racing a real demotion of a user who already holds an open seat, looped", { timeout: 60_000 }, async (_name, act, secondOpen) => {
    for (let round = 0; round < 8; round++) {
      const pair = await seatedPair({ secondOpen });
      const [asked, demoted] = await Promise.all([act(pair), as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" })]);
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
      expect(demoted.statusCode, demoted.body).toBe(200);
      if (asked.statusCode === 201 || asked.statusCode === 200) {
        const requestId = secondOpen ? pair.second.requestId! : json(asked).reviewRequest.id;
        expect(await seatState(requestId, "pm2")).toBe("ineligible");
      } else {
        expect([asked.statusCode, json(asked).code], asked.body).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
      }
      expect(await seatState(pair.first.requestId!, "pm2")).toBe("ineligible");
    }
  });

  it("two reconciles of one user across two deliverables do not deadlock", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 6; round++) {
      const pair = await seatedPair({ secondOpen: true });
      await handle.db.insert(reviewRequestReviewers).values({
        id: generateId(), workspaceId: "a", requestId: pair.second.requestId!, userId: ids.pm2, guestEmail: null,
      });
      const [demoted, unassigned] = await Promise.all([
        as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" }),
        as("owner", "PUT", "/projects/project-a/member-assignments", { memberId: "m-pm2", assigned: false }),
      ]);
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
      expect(demoted.statusCode, demoted.body).toBe(200);
      expect(unassigned.statusCode, unassigned.body).toBe(200);
      expect(await seatState(pair.first.requestId!, "pm2")).toBe("ineligible");
      expect(await seatState(pair.second.requestId!, "pm2")).toBe("ineligible");
    }
  });

  it("PATCH /projects/:id re-reads the project under its lock: a concurrent client change is not written back", async () => {
    await handle.db.insert(clients).values({ id: "client-z", workspaceId: "a", name: "Zed Co" }).onConflictDoNothing();
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE projects SET client_id = 'client-z' WHERE id = 'project-a'");
      const pending = as("owner", "PATCH", "/projects/project-a", { name: "Renamed while the client moves" });
      await waitForLockWaits(handle.pool, 1);
      await client.query("COMMIT");
      const response = await pending;
      expect(response.statusCode, response.body).toBe(200);
      const [project] = await handle.db.select().from(projects).where(eq(projects.id, "project-a"));
      expect(project!.clientId).toBe("client-z");
      expect(project!.name).toBe("Renamed while the client moves");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
      await handle.db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, "project-a"));
    }
  });

  it("an account deleted while a request waits on its deliverable cannot be left holding a pending seat", async () => {
    const pair = await seatedPair({ holder: "gone2" });
    const client = await handle.pool.connect();
    let asked: ReturnType<typeof askReview> | undefined;
    let deleted: ReturnType<typeof as> | undefined;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [pair.second.deliverableId]);
      asked = askReview(pair.second.versionId, ["gone2", "pm"]);
      await waitForLockWaits(handle.pool, 1);
      deleted = app.inject({ method: "DELETE", url: "/api/v1/me", headers: { ...HEADERS, cookie: cookies.gone2 } });
      await waitForLockWaits(handle.pool, 2);
      await client.query("COMMIT");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
    const [askedResponse, deletedResponse] = await Promise.all([asked!, deleted!]);
    expect(deletedResponse.statusCode, deletedResponse.body).toBe(200);
    if (askedResponse.statusCode !== 201) {
      expect([askedResponse.statusCode, json(askedResponse).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    }
    const seats = (await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.userId, ids.gone2)));
    expect(seats.length).toBeGreaterThan(0);
    expect(seats.map((seat) => seat.state)).toEqual(seats.map(() => "ineligible"));
  });

  it("a deleted account cannot be given a seat, on request or on amend", async () => {
    const pair = await seatedPair({ secondOpen: true });
    await handle.db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, ids.gone));
    const asked = await askReview(pair.first.versionId, ["gone"]);
    // The first deliverable already has an open request, so the version cannot open another;
    // use a fresh version for the request and the second request for the amend.
    expect([asked.statusCode, json(asked).code]).toEqual([409, "INVALID_TRANSITION"]);
    const fresh = await world();
    const requested = await askReview(fresh.versionId, ["gone"]);
    expect([requested.statusCode, json(requested).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    const amended = await amend(pair.second.requestId!, ["gone"]);
    expect([amended.statusCode, json(amended).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
  });

  it("request review waits for an account deletion in flight and then refuses the seat", async () => {
    const w = await world();
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE users SET deleted_at = now() WHERE id = $1", [ids.pm]);
      const { state, done } = settle(askReview(w.versionId, ["pm"]));
      await waitForLockWaits(handle.pool, 1);
      expect(state.settled, "the request must wait on the user row").toBe(false);
      await client.query("COMMIT");
      const response = await done;
      expect([response.statusCode, json(response).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
      await handle.db.update(users).set({ deletedAt: null }).where(eq(users.id, ids.pm));
    }
  });

  it("request review re-checks deletedAt under the deliverable lock", async () => {
    const w = await world();
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [w.deliverableId]);
      const pending = askReview(w.versionId, ["pm"]);
      await waitForLockWaits(handle.pool, 1);
      await client.query("UPDATE deliverables SET deleted_at = now(), purge_after = now() WHERE id = $1", [w.deliverableId]);
      await client.query("COMMIT");
      const response = await pending;
      expect([response.statusCode, json(response).code]).toEqual([404, "NOT_FOUND"]);
      expect(await handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, w.versionId))).toHaveLength(0);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("DELETE /projects/:id locks the project before its deliverables: no deadlock with request review", async () => {
    await handle.db.insert(projects).values({ id: "project-del", workspaceId: "a", name: "Doomed", clientId: "client-a" });
    const deliverableId = generateId();
    await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId: "project-del", name: "Gone", createdById: ids.editor });
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SELECT id FROM projects WHERE id = 'project-del' FOR SHARE");
      const pending = as("owner", "DELETE", "/projects/project-del", undefined, null);
      await waitForLockWaits(handle.pool, 1);
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [deliverableId]);
      await client.query("COMMIT");
      const response = await pending;
      expect(response.statusCode, response.body).toBe(200);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });


  /** A route that removes access must wait for the member row, as request review does by holding it FOR SHARE. */
  async function waitsOnMemberRow(memberId: string, table: "client_project_access" | "project_member_assignments", run: () => Promise<{ statusCode: number; body: string }>) {
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM workspace_members WHERE id = $1 FOR SHARE", [memberId]);
      const { state, done } = settle(run());
      await waitForLockWaits(handle.pool, 1);
      expect(state.settled, "the route must wait on the member row").toBe(false);
      // It must not have deleted anything yet: a deleted row would still be locked by it.
      const probe = await client.query(`SELECT id FROM ${table} WHERE member_id = $1 FOR UPDATE NOWAIT`, [memberId]).then(
        (result) => result.rowCount,
        (error: Error) => error.message,
      );
      expect(probe, "the route took a grant or assignment row before the member row").toEqual(expect.any(Number));
      expect(probe, "the probe needs rows to be meaningful").toBeGreaterThan(0);
      await client.query("COMMIT");
      const response = await done;
      expect(response.statusCode, response.body).toBe(200);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }

  async function projectWithGrant(options: { approvedVersion?: boolean } = {}) {
    const projectId = generateId();
    await handle.db.insert(projects).values({ id: projectId, workspaceId: "a", name: `Race ${projectId.slice(0, 6)}`, clientId: "client-a" });
    await handle.db.insert(clientProjectAccess).values({ id: generateId(), workspaceId: "a", clientId: "client-a", memberId: "m-client2", projectId });
    await handle.db.insert(projectMemberAssignments).values({ id: generateId(), workspaceId: "a", projectId, memberId: "m-pm" });
    const deliverableId = generateId();
    const versionId = generateId();
    await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId, name: "Race", createdById: ids.editor });
    await handle.db.insert(versions).values({
      id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: "a/race.mp4",
      uploadedBy: ids.editor, processingStatus: "ready", reviewStatus: options.approvedVersion === false ? "draft" : "internal_approved", isClientVisible: true,
    });
    await handle.db.update(deliverables).set({ currentVersionId: versionId }).where(eq(deliverables.id, deliverableId));
    return { projectId, versionId };
  }

  const askClient = async (versionId: string) =>
    as("owner", "POST", `/videos/versions/${versionId}/review-requests`, {
      stage: "client",
      reviewers: [{ userId: ids.client2 }],
      expectedRowVersion: (await versionRow(versionId)).rowVersion,
    });

  it("PUT /members/:id/client-access locks the member row before deleting grants", async () => {
    await projectWithGrant();
    await waitsOnMemberRow("m-client2", "client_project_access", () => as("owner", "PUT", "/members/m-client2/client-access", { projectIds: [] }, null));
  });

  it("PUT /projects/:id/client-access (granted false) locks the member row before deleting the grant", async () => {
    const { projectId } = await projectWithGrant();
    await waitsOnMemberRow("m-client2", "client_project_access", () => as("owner", "PUT", `/projects/${projectId}/client-access`, { memberId: "m-client2", granted: false }, null));
  });

  it("PUT /projects/:id/member-assignments (assigned false) locks the member row before deleting the assignment", async () => {
    const { projectId } = await projectWithGrant();
    await waitsOnMemberRow("m-pm", "project_member_assignments", () => as("owner", "PUT", `/projects/${projectId}/member-assignments`, { memberId: "m-pm", assigned: false }, null));
  });

  it("DELETE /projects/:id locks the members holding grants or assignments before the project", async () => {
    const { projectId } = await projectWithGrant({ approvedVersion: false });
    await waitsOnMemberRow("m-client2", "client_project_access", () => as("owner", "DELETE", `/projects/${projectId}`, undefined, null));
  });

  it("DELETE /projects/:id racing request review on a project with grants never deadlocks, looped", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 6; round++) {
      const { projectId, versionId } = await projectWithGrant();
      const [deleted, asked] = await Promise.all([as("owner", "DELETE", `/projects/${projectId}`, undefined, null), askClient(versionId)]);
      if (deleted.statusCode === 200) {
        expect([asked.statusCode, json(asked).code], asked.body).toEqual([404, "NOT_FOUND"]);
        expect(await handle.db.select().from(projects).where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))).toHaveLength(0);
      } else {
        // A request that opened first is permanent history: the project is kept.
        expect([deleted.statusCode, asked.statusCode], `${deleted.body} ${asked.body}`).toEqual([409, 201]);
        expect(await handle.db.select().from(projects).where(eq(projects.id, projectId))).toHaveLength(1);
      }
    }
  });

  it("PUT /members/:id/client-access racing request review never deadlocks and leaves no live seat, looped", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 6; round++) {
      const { versionId } = await projectWithGrant();
      const [put, asked] = await Promise.all([
        as("owner", "PUT", "/members/m-client2/client-access", { projectIds: [] }, null),
        askClient(versionId),
      ]);
      expect(put.statusCode, put.body).toBe(200);
      if (asked.statusCode === 201) expect(await seatState(json(asked).reviewRequest.id, "client2")).toBe("ineligible");
      else expect([asked.statusCode, json(asked).code], asked.body).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    }
  });

  describe("the last owner", () => {
    const mayaMemberId = async () =>
      (await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, ids.owner)))[0]!.id;
    const ownerCount = async () =>
      (await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.role, "agency_owner"))).filter((row) => row.workspaceId === "a").length;

    it("two owners demoting each other: exactly one succeeds", { timeout: 60_000 }, async () => {
      const maya = await mayaMemberId();
      for (let round = 0; round < 5; round++) {
        const results = await Promise.all([
          as("owner", "PATCH", "/members/m-owner2/role", { role: "project_manager" }, null),
          as("owner2", "PATCH", `/members/${maya}/role`, { role: "project_manager" }, null),
        ]);
        const left = await ownerCount();
        await handle.db.update(workspaceMembers).set({ role: "agency_owner" }).where(inArray(workspaceMembers.id, [maya, "m-owner2"]));
        expect(results.filter((r) => r.statusCode === 200), results.map((r) => r.body).join(" ")).toHaveLength(1);
        expect(left).toBe(1);
        const loser = results.find((r) => r.statusCode !== 200)!;
        expect([
          [403, "FORBIDDEN"],
          [409, "LAST_OWNER_PROTECTED"],
        ]).toContainEqual([loser.statusCode, json(loser).code]);
      }
    });

    it("two owners removing each other: exactly one succeeds", { timeout: 60_000 }, async () => {
      const maya = await mayaMemberId();
      for (let round = 0; round < 5; round++) {
        const rows = await handle.db.select().from(workspaceMembers).where(inArray(workspaceMembers.id, [maya, "m-owner2"]));
        const results = await Promise.all([
          as("owner", "DELETE", "/members/m-owner2", undefined, null),
          as("owner2", "DELETE", `/members/${maya}`, undefined, null),
        ]);
        const left = await ownerCount();
        const present = await handle.db.select().from(workspaceMembers).where(inArray(workspaceMembers.id, [maya, "m-owner2"]));
        const missing = rows.filter((row) => !present.some((p) => p.id === row.id));
        if (missing.length > 0) await handle.db.insert(workspaceMembers).values(missing);
        expect(results.filter((r) => r.statusCode === 200), results.map((r) => r.body).join(" ")).toHaveLength(1);
        expect(left).toBe(1);
        const loser = results.find((r) => r.statusCode !== 200)!;
        expect([loser.statusCode, json(loser).code]).toEqual([409, "LAST_OWNER_PROTECTED"]);
      }
    });
  });

  it("DELETE /tasks/:id locks the task's deliverables before the task: no deadlock with a review command", async () => {
    const pair = await seatedPair();
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [pair.second.deliverableId]);
      const pending = as("owner", "DELETE", `/tasks/${pair.taskId}`, undefined, null);
      await waitForLockWaits(handle.pool, 1);
      await client.query("SELECT id FROM tasks WHERE id = $1 FOR UPDATE", [pair.taskId]);
      await client.query("COMMIT");
      const response = await pending;
      expect(response.statusCode, response.body).toBe(200);
      expect(await handle.db.select().from(tasks).where(eq(tasks.id, pair.taskId))).toHaveLength(0);
      const [kept] = await handle.db.select().from(deliverables).where(eq(deliverables.id, pair.second.deliverableId));
      expect(kept!.taskId).toBeNull();
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("delete version re-reads the deliverable and its versions under the lock", async () => {
    const w = await world();
    const pending2 = generateId();
    await handle.db.insert(versions).values({
      id: pending2, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4",
      uploadedBy: ids.editor, processingStatus: "processing",
    });
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [w.deliverableId]);
      const pending = as("owner", "DELETE", `/videos/versions/${pending2}`, undefined, null);
      await waitForLockWaits(handle.pool, 1);
      // The transcode lands first: version 2 is ready and current, version 1 superseded.
      await client.query("UPDATE versions SET processing_status = 'ready' WHERE id = $1", [pending2]);
      await client.query("UPDATE versions SET review_status = 'superseded' WHERE id = $1", [w.versionId]);
      await client.query("UPDATE deliverables SET current_version_id = $1, row_version = row_version + 1 WHERE id = $2", [pending2, w.deliverableId]);
      await client.query("COMMIT");
      const response = await pending;
      expect(response.statusCode, response.body).toBe(200);
      expect((await deliverableRow(w.deliverableId)).currentVersionId).toBe(w.versionId);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("delete version racing a version becoming ready leaves current pointing at a ready version, looped", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 6; round++) {
      const w = await world();
      const v2 = generateId();
      await handle.db.insert(versions).values({
        id: v2, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4",
        uploadedBy: ids.editor, processingStatus: "processing",
      });
      const repo = createRepository(handle.db).systemScope("a", "test: ready racing delete");
      const [deleted, readied] = await Promise.all([
        as("owner", "DELETE", `/videos/versions/${w.versionId}`, undefined, null),
        markVersionReady(repo, { versionId: v2 }),
      ]);
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect(readied).toBe("ready");
      const current = (await deliverableRow(w.deliverableId)).currentVersionId;
      expect(current).toBe(v2);
      expect((await versionRow(w.versionId)).deletedAt).not.toBeNull();
    }
  });
});

describe("reconcile over a script, a board and a video at once", () => {
  const made = (response: Awaited<ReturnType<typeof as>>) => {
    expect(response.statusCode, response.body).toBe(201);
    return json(response);
  };

  /** One open request of each kind, each waiting for both managers. */
  async function oneOfEach() {
    const w = await world();
    const scriptId = made(await as("pm", "POST", "/scripts", { title: "Cold open", projectId: "project-a", visibility: "workspace" })).script.id as string;
    const scriptVersionId = made(await as("owner", "POST", `/scripts/${scriptId}/versions`, { label: "One" })).version.id as string;
    const boardId = made(await as("pm", "POST", "/projects/project-a/storyboards", { title: "Cold open" })).storyboard.id as string;
    made(await as("pm", "POST", `/storyboards/${boardId}/frames`, { caption: "A" }));
    const boardVersionId = made(await as("owner", "POST", `/storyboards/${boardId}/versions`, { label: "One" })).version.id as string;
    const ask = async (url: string, rowVersion: number) =>
      made(await as("owner", "POST", `${url}/review-requests`, { stage: "internal", rule: "all", reviewers: [{ userId: ids.pm }, { userId: ids.pm2 }], expectedRowVersion: rowVersion })).reviewRequest.id as string;
    const [scriptVersion] = await handle.db.select().from(scriptVersions).where(eq(scriptVersions.id, scriptVersionId));
    const [boardVersion] = await handle.db.select().from(storyboardVersions).where(eq(storyboardVersions.id, boardVersionId));
    return {
      containers: { scripts: scriptId, storyboards: boardId, deliverables: w.deliverableId },
      requests: {
        scripts: await ask(`/script-versions/${scriptVersionId}`, scriptVersion!.rowVersion),
        storyboards: await ask(`/storyboard-versions/${boardVersionId}`, boardVersion!.rowVersion),
        deliverables: await ask(`/videos/versions/${w.versionId}`, (await versionRow(w.versionId)).rowVersion),
      },
    };
  }

  it.each(["scripts", "storyboards", "deliverables"] as const)("takes its turn with a decision on one of the %s, whichever comes first", { timeout: 60_000 }, async (table) => {
    for (const demotionFirst of [true, false]) {
      const { containers, requests } = await oneOfEach();
      const demote = () => as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" });
      const approve = () => decide("pm", requests[table]);
      const held = { table, id: containers[table] };
      const [demoted, decided] = demotionFirst
        ? await inOrder(held, demote, approve)
        : (await inOrder(held, approve, demote)).reverse();
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
      expect(demoted!.statusCode, demoted!.body).toBe(200);
      expect(decided!.statusCode, decided!.body).toBe(201);
      for (const requestId of Object.values(requests)) {
        const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
        expect(seats.find((seat) => seat.userId === ids.pm2)!.state).toBe("ineligible");
      }
      // Waiting only for the one who decided, that request is complete.
      expect((await requestRow(requests[table])).status).toBe("approved");
    }
  });
});
