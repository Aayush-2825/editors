/**
 * The rule fixtures (`src/testing/fixtures.ts`) as real rows, so loaded
 * contexts can be compared with hand-built ones. Workspace `ws-1` is the
 * fixture world; `ws-2` is another tenant that must never show through.
 */
import {
  clientProjectAccess,
  clients,
  comments,
  createRepository,
  deliverables,
  guestIdentities,
  guestSessions,
  payoutRequests,
  projectMemberAssignments,
  projects,
  reviewRequestReviewers,
  reviewRequests,
  scriptMembers,
  scripts,
  scriptVersions,
  shareLinks,
  storyboards,
  storyboardVersions,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
  workspaces,
} from "@repo/db";
import { createTestDatabase, type TestDatabase } from "@repo/db/testing";
import type { MemberRole } from "../../src/actor.js";
import { IDS, WS, world, type World } from "../../src/testing/fixtures.js";

/** Tables with a UUID check need UUID ids (D18). */
export const UUID = {
  request: "00000000-0000-4000-8000-000000000001",
  seatPm: "00000000-0000-4000-8000-000000000002",
  seatOwner: "00000000-0000-4000-8000-000000000003",
  guest: "00000000-0000-4000-8000-000000000004",
  guestSession: "00000000-0000-4000-8000-000000000005",
  scriptRequest: "00000000-0000-4000-8000-000000000006",
  scriptSeatPm: "00000000-0000-4000-8000-000000000007",
  scriptSeatOwner: "00000000-0000-4000-8000-000000000008",
  scriptGuest: "00000000-0000-4000-8000-000000000009",
  scriptGuestSession: "00000000-0000-4000-8000-00000000000a",
  board: "00000000-0000-4000-8000-00000000000b",
  boardVersion: "00000000-0000-4000-8000-00000000000c",
  boardRequest: "00000000-0000-4000-8000-00000000000d",
  boardSeatPm: "00000000-0000-4000-8000-00000000000e",
  boardSeatOwner: "00000000-0000-4000-8000-00000000000f",
} as const;

const STAFF: [string, MemberRole, string][] = [
  [IDS.owner, "agency_owner", "Olga"],
  [IDS.pm, "project_manager", "Priya"],
  [IDS.editor, "editor", "Ed"],
  [IDS.otherEditor, "editor", "Tom"],
  [IDS.scriptwriter, "scriptwriter", "Sam"],
];

/** `world()` with the ids the database accepts. */
export function seededWorld(): World {
  const w = world();
  const request = w.requests[0]!;
  request.id = UUID.request;
  request.reviewers[0]!.id = UUID.seatPm;
  request.reviewers[1]!.id = UUID.seatOwner;
  const scriptRequest = w.requests[1]!;
  scriptRequest.id = UUID.scriptRequest;
  scriptRequest.reviewers[0]!.id = UUID.scriptSeatPm;
  scriptRequest.reviewers[1]!.id = UUID.scriptSeatOwner;
  const boardRequest = w.requests[2]!;
  boardRequest.id = UUID.boardRequest;
  boardRequest.reviewers[0]!.id = UUID.boardSeatPm;
  boardRequest.reviewers[1]!.id = UUID.boardSeatOwner;
  boardRequest.storyboardVersionId = UUID.boardVersion;
  w.storyboards[0]!.id = UUID.board;
  w.storyboardVersions[0]!.id = UUID.boardVersion;
  w.storyboardVersions[0]!.storyboardId = UUID.board;
  w.members[0]!.id = `m-${IDS.editor}`;
  return w;
}

export async function seedDatabase(label: string): Promise<TestDatabase> {
  const database = await createTestDatabase(label);
  const { db } = database.migrator;
  const w = seededWorld();

  await db.insert(workspaces).values([
    { id: WS, name: "Starship Studio", slug: "starship" },
    { id: "ws-2", name: "Other Studio", slug: "other" },
  ]);
  await db.insert(users).values(
    [...STAFF.map(([id, , name]) => [id, name]), [IDS.client, "Carla"], ["u-admin", "Ada"], ["u-rival", "Rae"]].map(
      ([id, name]) => ({ id: id!, name: name!, email: `${name!.toLowerCase()}@starship.test`, isPlatformAdmin: id === "u-admin" }),
    ),
  );
  await db.insert(clients).values([
    { id: "c-1", workspaceId: WS, name: "Nimbus Foods" },
    { id: "c-2", workspaceId: WS, name: "Orbit Drinks" },
  ]);
  await db.insert(workspaceMembers).values([
    ...STAFF.map(([userId, role]) => ({ id: `m-${userId}`, workspaceId: WS, userId, role })),
    { id: `m-${IDS.client}`, workspaceId: WS, userId: IDS.client, role: "client_reviewer" as const, clientId: "c-1" },
    { id: "m-rival", workspaceId: "ws-2", userId: "u-rival", role: "agency_owner" as const },
  ]);

  const repo = createRepository(db).systemScope(WS, "test fixtures");
  await repo.insert(projects).values(w.projects.map((p) => ({ ...p, name: `Project ${p.id}` })));
  await repo.insert(clientProjectAccess).values({ id: "g-1", clientId: "c-1", memberId: `m-${IDS.client}`, projectId: "p-1" });
  await repo.insert(projectMemberAssignments).values(
    [IDS.editor, IDS.scriptwriter].map((userId) => ({ id: `a-${userId}`, projectId: "p-1", memberId: `m-${userId}` })),
  );
  const categories = [...new Set(w.tasks.map((t) => t.category))];
  await repo
    .insert(workflowStatuses)
    .values(categories.map((category) => ({ id: `st-${category}`, label: category, systemCategory: category })));
  await repo.insert(tasks).values(
    w.tasks.map((t) => ({
      id: t.id,
      projectId: t.projectId,
      statusId: `st-${t.category}`,
      assigneeId: t.assigneeId,
      title: `Task ${t.id}`,
    })),
  );
  await repo.insert(deliverables).values(
    w.deliverables.map((d) => ({
      id: d.id,
      projectId: d.projectId,
      taskId: d.taskId,
      name: `Deliverable ${d.id}`,
      createdById: d.createdById,
      status: d.status,
    })),
  );
  await repo.insert(versions).values(
    w.versions.map((v) => ({
      id: v.id,
      deliverableId: v.deliverableId,
      versionNumber: 1,
      originalKey: `workspaces/${WS}/uploads/${v.id}/original`,
      uploadedBy: v.uploadedBy,
      processingStatus: v.processingStatus,
      reviewStatus: v.reviewStatus,
      isClientVisible: v.isClientVisible,
      clientDownloadEnabled: v.clientDownloadEnabled,
    })),
  );
  await repo.insert(scripts).values(
    w.scripts.map((s) => ({ id: s.id, projectId: s.projectId, title: `Script ${s.id}`, visibility: s.visibility, createdByUserId: s.createdById })),
  );
  await repo.insert(scriptMembers).values({ scriptId: "s-2", userId: IDS.otherEditor });
  await repo.insert(scriptVersions).values(
    w.scriptVersions.map((v, n) => ({
      id: v.id,
      scriptId: v.scriptId,
      versionNumber: n + 1,
      title: `Script ${v.scriptId}`,
      label: v.id,
      // A snapshot has the reason `restore`; only publishing writes `content` with `manual`.
      reason: v.published ? ("manual" as const) : ("restore" as const),
      content: [],
      createdByUserId: v.publishedById,
      reviewStatus: v.reviewStatus,
      isClientVisible: v.isClientVisible,
      clientDownloadEnabled: v.clientDownloadEnabled,
    })),
  );
  await repo.insert(storyboards).values(
    w.storyboards.map((b) => ({ id: b.id, projectId: b.projectId, title: `Board ${b.id}`, createdById: b.createdById })),
  );
  await repo.insert(storyboardVersions).values(
    w.storyboardVersions.map((v) => ({
      id: v.id,
      storyboardId: v.storyboardId,
      versionNumber: 1,
      title: `Board ${v.storyboardId}`,
      aspectRatio: "16:9" as const,
      label: "v1",
      publishedById: v.publishedById,
      reviewStatus: v.reviewStatus,
      isClientVisible: v.isClientVisible,
      clientDownloadEnabled: v.clientDownloadEnabled,
    })),
  );
  for (const request of w.requests) {
    await repo.insert(reviewRequests).values({
      id: request.id,
      projectId: "p-1",
      clientId: "c-1",
      ...(request.versionId !== null
        ? { deliverableId: "d-1", versionId: request.versionId }
        : request.scriptVersionId
          ? { subjectKind: "script_version" as const, scriptId: "s-1", scriptVersionId: request.scriptVersionId }
          : { subjectKind: "storyboard_version" as const, storyboardId: UUID.board, storyboardVersionId: request.storyboardVersionId }),
      stage: request.stage,
      status: request.status,
      statusBefore: "draft",
      requestedBy: request.requestedBy,
    });
    await repo.insert(reviewRequestReviewers).values(request.reviewers.map((s) => ({ ...s, requestId: request.id })));
  }
  await repo.insert(comments).values(
    w.comments.map((c) => ({
      id: c.id,
      versionId: c.versionId,
      scriptId: c.scriptId ?? null,
      scriptVersionId: c.scriptVersionId ?? null,
      audience: c.audience,
      authorUserId: c.authorUserId,
      body: { type: "doc" },
      plainText: `Note ${c.id}`,
    })),
  );
  await repo.insert(shareLinks).values(
    w.shareLinks.map((link) => ({ ...link, status: "active" as const, tokenHash: `hash-${link.id}` })),
  );
  await repo.insert(guestIdentities).values({
    id: UUID.guest,
    shareLinkId: "l-1",
    email: IDS.guestEmail,
    displayName: "Gina",
  });
  // Her code was entered in this session.
  await repo.insert(guestSessions).values({
    id: UUID.guestSession,
    shareLinkId: "l-1",
    guestIdentityId: UUID.guest,
    displayName: "Gina",
    tokenHash: "hash-session",
    verifiedAt: new Date(),
    lastSeenAt: new Date(),
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  await repo.insert(guestIdentities).values({ id: UUID.scriptGuest, shareLinkId: "l-s", email: IDS.guestEmail, displayName: "Gina" });
  await repo.insert(guestSessions).values({
    id: UUID.scriptGuestSession,
    shareLinkId: "l-s",
    guestIdentityId: UUID.scriptGuest,
    displayName: "Gina",
    tokenHash: "hash-script-session",
    verifiedAt: new Date(),
    lastSeenAt: new Date(),
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  await repo.insert(payoutRequests).values(
    w.payouts.map((p) => ({
      id: p.id,
      editorUserId: p.requesterId,
      status: p.status,
      amountCents: 5000,
      payoutMethod: "bank",
      payoutDetails: "test",
    })),
  );

  const rival = createRepository(db).systemScope("ws-2", "test fixtures");
  await rival.insert(projects).values({ id: "p-rival", name: "Rival project" });
  await rival.insert(deliverables).values({ id: "d-rival", projectId: "p-rival", name: "Rival cut" });
  await rival.insert(versions).values({
    id: "v-rival",
    deliverableId: "d-rival",
    versionNumber: 1,
    originalKey: "workspaces/ws-2/uploads/v-rival/original",
    uploadedBy: "u-rival",
    isClientVisible: true,
  });

  await rival.insert(scripts).values({ id: "s-rival", title: "Rival script" });
  await rival.insert(scriptVersions).values({ id: "sv-rival", scriptId: "s-rival", versionNumber: 1, title: "Rival", label: "v1", content: [], isClientVisible: true });

  return database;
}
