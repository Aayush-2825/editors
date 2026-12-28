import {
  clientProjectAccess,
  deliverables,
  eq,
  invitations,
  projectFiles,
  projects,
  reviewRequests,
  users,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import type { InjectOptions } from "fastify";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMediaRows } from "./scripts/purge-orphans.js";
import { app, asOwnerA, B_MARK, cookie, handle, inviteUser, signedWebhook, snapshotB, startHarness, stopHarness } from "../test/fixtures.js";

/**
 * Signed in as the owner of workspace A, every id belonging to workspace B must
 * behave as if it did not exist (ARCHITECTURE §5.3). Covers the A2.2 routes.
 */
beforeAll(startHarness, 60_000);
afterAll(stopHarness);

describe("cross-tenant access", () => {
  const cases: [InjectOptions["method"], string, object?][] = [
    ["GET", "/projects/project-b"],
    ["PATCH", "/projects/project-b", { name: "Taken" }],
    ["POST", "/projects", { name: "Linked", clientId: "client-b" }],
    ["DELETE", "/projects/project-b"],
    ["POST", "/projects/project-b/claim"],
    ["GET", "/projects/project-b/folders"],
    ["POST", "/projects/project-b/folders", { name: "Taken" }],
    ["DELETE", "/projects/project-b/folders/folder-b"],
    ["DELETE", "/projects/project-a/folders/folder-b"],
    ["PATCH", "/videos/assets/asset-b", { title: "Taken" }],
    ["GET", "/projects/project-b/members"],
    ["PUT", "/projects/project-b/member-assignments", { memberId: "member-a", assigned: true }],
    ["PUT", "/projects/project-a/member-assignments", { memberId: "member-b", assigned: true }],
    ["PUT", "/projects/project-b/client-access", { memberId: "member-a", granted: true }],
    ["PUT", "/projects/project-a/client-access", { memberId: "member-b", granted: true }],
    ["PATCH", "/workflow-statuses/status-b", { label: "Taken" }],
    ["PATCH", "/guides/guide-b", { title: "Taken" }],
    ["POST", "/guides/guide-b/read"],
    ["DELETE", "/library/resource-b"],
    ["POST", "/tasks", { projectId: "project-b", title: "Planted" }],
    ["POST", "/tasks", { projectId: "project-a", statusId: "status-b", title: "Planted" }],
    ["PATCH", "/tasks/task-b", { title: "Taken" }],
    ["PATCH", "/tasks/task-a", { statusId: "status-b", expectedRowVersion: 0 }],
    ["POST", "/tasks/task-b/transition", { toStatusId: "status-a", expectedRowVersion: 0 }],
    ["POST", "/tasks/task-a/transition", { toStatusId: "status-b", expectedRowVersion: 0 }],
    ["POST", "/tasks/task-b/reorder", { beforeId: null, afterId: null }],
    ["DELETE", "/tasks/task-b"],
    ["GET", "/projects/project-b/videos"],
    ["GET", "/videos/versions/version-b"],
    ["GET", "/videos/versions/version-b/comments"],
    ["GET", "/videos/versions/version-b/reviewer-candidates?stage=internal"],
    ["GET", "/videos/versions/version-b/reviewer-candidates?stage=client"],
    ["POST", "/videos/versions/version-b/comments", { body: "Taken", frame: 0 }],
    ["PATCH", "/videos/versions/version-b/visibility", { isClientVisible: false, expectedRowVersion: 0 }],
    ["POST", "/comments/comment-b-client/resolve", {}],
    ["POST", "/comments/comment-b-internal/reopen", {}],
    ["PATCH", "/comments/comment-b-client/audience", { audience: "internal" }],
    ["POST", "/deliverables/asset-b/deliver", { expectedRowVersion: 0 }],
    ["DELETE", "/videos/assets/asset-b"],
    ["DELETE", "/videos/versions/version-b"],
    [
      "POST",
      "/videos/versions/version-a/comments",
      { body: "Taken", frame: 0, parentId: "comment-b-client" },
    ],
    ["POST", "/share-links", { scope: "video", mode: "review", assetId: "asset-b" }],
    ["POST", "/share-links", { scope: "folder", mode: "review", projectId: "project-b" }],
    ["DELETE", "/share-links/link-b", { expectedRowVersion: 0 }],
    [
      "POST",
      "/videos/versions/version-b/review-requests",
      { stage: "internal", reviewers: [{ userId: "user-b" }], expectedRowVersion: 0 },
    ],
    ["POST", "/review-requests/request-b/decisions", { decision: "approve" }],
    ["POST", "/review-requests/request-b/cancel", { expectedRowVersion: 0 }],
    ["PATCH", "/review-requests/request-b/reviewers", { remove: ["seat-b"], expectedRowVersion: 0 }],
    ["POST", "/scripts", { title: "Planted", projectId: "project-b" }],
    ["GET", "/scripts/script-b"],
    ["PATCH", "/scripts/script-b", { title: "Taken" }],
    ["PATCH", "/scripts/script-a", { projectId: "project-b" }],
    ["DELETE", "/scripts/script-b?expectedRowVersion=0"],
    ["POST", "/scripts/script-a/versions/script-version-b/restore"],
    ["GET", "/script-versions/script-version-b"],
    ["GET", "/script-versions/script-version-b/comments"],
    ["POST", "/script-versions/script-version-b/comments", { body: "Taken" }],
    ["POST", "/share-links", { scope: "script", scriptId: "script-b" }],
    ["GET", "/script-versions/script-version-b/reviewer-candidates?stage=internal"],
    ["PATCH", "/script-versions/script-version-b/visibility", { isClientVisible: true, expectedRowVersion: 0 }],
    [
      "POST",
      "/script-versions/script-version-b/review-requests",
      { stage: "internal", reviewers: [{ userId: "user-b" }], expectedRowVersion: 0 },
    ],
    ["GET", "/script-versions/script-version-a/diff?against=script-version-b"],
    ["GET", "/channels/channel-b/messages"],
    ["POST", "/channels/channel-b/messages", { body: "Taken" }],
    ["PATCH", "/messages/message-b", { body: "Taken" }],
    ["DELETE", "/messages/message-b"],
    ["POST", "/messages/message-b/reactions", { emoji: "👍" }],
    ["PATCH", "/channels/channel-b", { name: "Taken" }],
    ["POST", "/channels/channel-b/archive"],
    ["GET", "/channels/channel-b/mention-candidates"],
    ["GET", "/portal/channels/channel-b/messages"],
    ["POST", "/portal/channels/channel-b/messages", { body: "Taken" }],
    ["POST", "/portal/channels/channel-b/read"],
    ["PATCH", "/portal/messages/message-b", { body: "Taken" }],
    ["DELETE", "/portal/messages/message-b"],
    ["POST", "/portal/messages/message-b/reactions", { emoji: "👍" }],
    ["DELETE", "/invitations/invite-b"],
    ["PATCH", "/members/member-b/role", { role: "editor" }],
    ["DELETE", "/members/member-b"],
    ["PUT", "/members/member-b/client-access", { projectIds: [] }],
    ["POST", "/notifications/notification-b/read"],
    ["POST", "/inbox/notification-b/read", { read: true }],
    ["POST", "/inbox/notification-b/archive"],
    ["GET", "/tasks/task-b/comments"],
    ["POST", "/tasks/task-b/comments", { body: "Planted" }],
    ["PATCH", "/payouts/requests/payout-b", { status: "approved", expectedRowVersion: 0 }],
  ];

  it.each(cases)("%s %s returns 404 and leaves workspace B unchanged", async (method, url, body) => {
    const before = await snapshotB();
    const response = await asOwnerA(method, url, body);
    expect(response.statusCode, response.body).toBe(404);
    expect(await snapshotB()).toEqual(before);
  });

  it("no longer has the old decide endpoint", async () => {
    const before = await snapshotB();
    const response = await asOwnerA("POST", "/videos/versions/version-b/review", { decision: "approved" });
    expect(response.statusCode, response.body).toBe(404);
    expect(await snapshotB()).toEqual(before);
  });

  it("refuses a user from another workspace as assignee", async () => {
    const [owner] = await handle.db
      .select()
      .from(workspaceMembers)
      .where(eq(workspaceMembers.id, "member-b"));
    const response = await asOwnerA("POST", "/tasks", {
      projectId: "project-a",
      title: "Planted",
      assigneeId: owner!.userId,
    });
    expect(response.statusCode, response.body).toBe(404);
    const planned = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/projects/project-a/videos/plan",
      headers: { cookie, "x-workspace-slug": "studio-a", "idempotency-key": randomUUID() },
      payload: { name: "Planted", assigneeId: owner!.userId },
    });
    expect(planned.statusCode, planned.body).toBe(404);
  });

  it.each([
    "/projects",
    "/tasks",
    "/tasks/kanban",
    "/workload",
    "/workload/export.csv",
    `/search?q=${B_MARK}`,
    "/workflow-statuses",
    "/custom-fields",
    "/dashboard/layout",
    "/guides",
    "/library",
    "/share-links",
    "/scripts",
    "/scripts?projectId=project-b",
    "/scripts?limit=100",
    `/scripts?limit=100&search=${B_MARK}`,
    "/projects/project-a/edited",
    "/channels",
    "/portal/channels",
    "/members",
    "/clients",
    "/invitations",
    "/notifications",
    "/inbox?tab=needs_review",
    "/inbox?tab=mentions",
    "/inbox?tab=assigned",
    "/inbox?tab=updates",
    "/tasks/task-a/comments",
    "/activity",
    "/audit-logs",
    "/billing",
    "/payouts/summary",
  ])("GET %s returns nothing from workspace B", async (url) => {
    const response = await asOwnerA("GET", url);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toMatch(new RegExp(`${B_MARK}|-b"|-b,`));
  });

  it.each(["/tasks", "/tasks/kanban", "/tasks/export.csv"])("GET %s of workspace B's project is 404", async (url) => {
    const response = await asOwnerA("GET", `${url}?projectId=project-b`);
    expect(response.statusCode, response.body).toBe(404);
    expect(response.body).not.toContain(B_MARK);
  });

  it("GET /review-queue lists nothing of workspace B, by view or by B's ids in the filters", async () => {
    const [owner] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "member-b"));
    // B has a video in review, so there is something to leak.
    await handle.db.update(deliverables).set({ currentVersionId: "version-b" }).where(eq(deliverables.id, "asset-b"));
    await handle.db.insert(reviewRequests).values({
      id: "00000000-0000-4000-8000-0000000000d2",
      workspaceId: "b",
      projectId: "project-b",
      deliverableId: "asset-b",
      versionId: "version-b",
      stage: "internal",
      statusBefore: "draft",
      requestedBy: owner!.userId,
    });
    for (const filter of ["", `&assigneeId=${owner!.userId}`, "&clientId=client-b"]) {
      const response = await asOwnerA("GET", `/review-queue?view=needs_review${filter}`);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({
        items: [],
        nextCursor: null,
        counts: { needs_review: 0, revisions: 0, ready_for_client: 0, approved: 0, delivered: 0 },
        facets: { assignees: [], clients: [] },
      });
    }
  });

  it("still serves the owner their own workspace", async () => {
    expect((await asOwnerA("GET", "/projects/project-a")).statusCode).toBe(200);
    expect((await asOwnerA("GET", "/projects/project-a/folders")).statusCode).toBe(200);
    expect((await asOwnerA("POST", "/guides/guide-a/read")).statusCode).toBe(200);
    expect((await asOwnerA("DELETE", "/library/resource-a")).statusCode).toBe(200);
    const search = await asOwnerA("GET", "/search?q=Aurora");
    expect(search.body).toContain("Aurora film");
  });
});

describe("references to things that are gone or hidden", () => {
  const comment = { body: "Trim the intro", frame: 0 };

  it("lets a guest reply to a client comment but not to an internal or foreign one", async () => {
    const guest = await app.inject({
      method: "POST",
      url: "/api/v1/share/token-a/guest",
      payload: { name: "Sam", email: "sam@client.test" },
    });
    const reply = (parentId: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/share/token-a/versions/version-a/comments",
        headers: { cookie: String(guest.headers["set-cookie"]).split(";")[0]! },
        payload: { ...comment, parentId },
      });
    for (const parentId of ["comment-a-internal", "comment-b-client", "missing"]) {
      const response = await reply(parentId);
      expect(response.statusCode, response.body).toBe(404);
      expect(response.body).toContain("COMMENT_NOT_FOUND");
    }
    expect((await reply("comment-a-client")).statusCode).toBe(201);
  });

  it("accepts an invitation whose project has since been deleted", async () => {
    await handle.db.insert(projects).values({ id: "kept", workspaceId: "a", name: "Kept" });
    await handle.db.insert(invitations).values({
      id: "invite-reviewer",
      workspaceId: "a",
      email: "rae@client.test",
      role: "client_reviewer",
      clientId: "client-a",
      projectIds: ["deleted-project", "project-b", "kept"],
      inviterId: (await handle.db.select().from(users).where(eq(users.email, "maya@starship.test")))[0]!.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const headers: Record<string, string> = { origin: "http://localhost:3000" };
    headers.cookie = (
      await inviteUser({ name: "Rae", email: "rae@client.test", invitationId: "invite-reviewer" })
    ).cookie;

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/invitations/invite-reviewer/accept",
      headers,
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(response.statusCode, response.body).toBe(200);
    const access = await handle.db.select().from(clientProjectAccess);
    expect(access.map((row) => row.projectId)).toEqual(["kept"]);
  });
});

describe("billing, payouts and platform routes", () => {
  async function expectUnchanged(run: () => ReturnType<typeof asOwnerA>, status: number) {
    const before = await snapshotB();
    const response = await run();
    expect(response.statusCode, response.body).toBe(status);
    expect(await snapshotB()).toEqual(before);
  }

  const userIdOf = async (memberId: string) =>
    (await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, memberId)))[0]!
      .userId;

  it("refuses payout writes that name another workspace's people or work", async () => {
    const theirs = await userIdOf("member-b");
    const mine = await userIdOf("member-a");
    await expectUnchanged(
      () => asOwnerA("PUT", `/payouts/profiles/${theirs}`, { rateMode: "per_task", rateCents: 1, currency: "USD" }),
      404,
    );
    const entry = { editorUserId: mine, entryType: "tip", amountCents: 100, currency: "USD", note: "Thanks" };
    for (const override of [{ editorUserId: theirs }, { projectId: "project-b" }, { taskId: "task-b" }]) {
      await expectUnchanged(() => asOwnerA("POST", "/payouts/ledger", { ...entry, ...override }), 404);
    }
  });

  it.each(["invoice.paid", "invoice.payment_failed"])(
    "does not apply %s to another workspace's invoice",
    async (eventType) => {
      await expectUnchanged(
        () =>
          signedWebhook("manual", {
            eventId: `evt-${eventType}`,
            eventType,
            workspaceId: "a",
            invoiceId: "invoice-b",
            amountCents: 1000,
            currency: "USD",
          }),
        404,
      );
    },
  );

  it("does not hand a session to a workspace the person is not in", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/handoff",
      headers: { cookie },
      payload: { targetSlug: "studio-b" },
    });
    expect(response.statusCode, response.body).toBe(403);
  });

  it("lists the session user's memberships, whatever user id the request names", async () => {
    const [other] = await handle.db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.id, "member-b"));
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/me?userId=${other!.userId}`,
      headers: { cookie, "x-user-id": other!.userId },
      payload: { userId: other!.userId },
    });
    expect(response.statusCode, response.body).toBe(200);
    const { memberships } = response.json() as { memberships: { workspaceId: string }[] };
    expect(memberships.map((m) => m.workspaceId)).toEqual(["a"]);
  });

  it("provisions no workspace for an anonymous caller or a workspace owner", async () => {
    const before = await handle.db.select().from(workspaces);
    for (const [headers, status] of [
      [{}, 401],
      [{ cookie }, 403],
    ] as const) {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/platform/workspaces",
        headers,
        payload: { name: "Nimbus", slug: "nimbus", ownerEmail: "owner@nimbus.test", ownerName: "Ro" },
      });
      expect(response.statusCode, response.body).toBe(status);
    }
    expect(await handle.db.select().from(workspaces)).toEqual(before);
  });

  it("keeps platform routes to platform admins, who see metadata and counts", async () => {
    const platform = (headers: Record<string, string>) =>
      app.inject({ method: "GET", url: "/api/v1/platform/workspaces", headers });
    expect((await platform({ cookie })).statusCode).toBe(403);

    await handle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.email, "maya@starship.test"));
    const listed = await platform({ cookie });
    expect(listed.statusCode, listed.body).toBe(200);
    const rows = (listed.json() as { workspaces: { id: string; memberCount: number; pendingInvitationCount: number }[] })
      .workspaces;
    expect(rows.find((row) => row.id === "b")).toMatchObject({ memberCount: 1, pendingInvitationCount: 1 });

    for (const [path, payload] of [
      ["status", { status: "read_only", expectedRowVersion: 0, reason: "Probe" }],
      ["settings", { payoutsEnabled: true }],
    ] as const) {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/platform/workspaces/missing/${path}`,
        headers: { cookie },
        payload,
      });
      expect(response.statusCode, response.body).toBe(404);
    }

    const created = await app.inject({
      method: "POST",
      url: "/api/v1/platform/workspaces",
      headers: { cookie },
      payload: { name: "Cirrus", slug: "cirrus", ownerEmail: "owner@cirrus.test", ownerName: "Kit" },
    });
    expect(created.statusCode, created.body).toBe(201);
    await handle.db.update(users).set({ isPlatformAdmin: false }).where(eq(users.email, "maya@starship.test"));
  });
});

describe("orphan purge references", () => {
  it("collects the media of every workspace, so none of it is deleted", async () => {
    const { versions, reservationKeys, projectFiles: files } = await loadMediaRows(handle.db);
    expect(files.map((file) => file.objectKey).sort()).toEqual(
      (await handle.db.select({ objectKey: projectFiles.objectKey }).from(projectFiles)).map((file) => file.objectKey).sort(),
    );
    expect(files.length).toBeGreaterThan(1);
    expect(versions.map((v) => v.id).sort()).toEqual(["version-a", "version-b"]);
    expect(reservationKeys.sort()).toEqual([
      "workspaces/a/uploads/00000000-0000-4000-8000-0000000000a1/original",
      "workspaces/b/uploads/00000000-0000-4000-8000-0000000000b1/original",
    ]);
  });
});
