import { writeFile } from "node:fs/promises";
import { createAuth } from "@repo/auth";
import { authorize, loadActor, loadPolicyContext } from "@repo/authz";
import {
  auditLogs,
  clientProjectAccess,
  clients,
  createRepository,
  createTestDatabase,
  deliverables,
  eq,
  projectMemberAssignments,
  projects,
  resetDatabase,
  tasks,
  users,
  versions as versionsTable,
  workflowStatuses,
  workspaceMembers,
  workspaces,
  type DbClientHandle,
  type TestDatabase,
  comments,
  editorLedgerEntries,
  guestIdentities,
  reviewDecisions,
  reviewRequestReviewers,
  reviewRequests,
  shareLinks,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SEED_USERS, SEED_WORKSPACE } from "./scripts/seed-data.js";
import { runSeed, type SeedDeps } from "./scripts/seed.js";
import type { VideoTranscodeJobPayload } from "./services/video-queue.js";

/**
 * Runs the seed against its own throwaway database on the dev Postgres
 * server, so `pnpm test` never touches the dev database.
 */
const PLACEHOLDER_WORDS = /\b(test|lorem|ipsum|foo|bar|asdf|example|placeholder|todo)\b/i;

function seededStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.values(value).flatMap(seededStrings);
  }
  return [];
}

type CountTable = Parameters<DbClientHandle["db"]["$count"]>[0];
const count = (handle: DbClientHandle, table: CountTable) => handle.db.$count(table);

describe("db:seed", () => {
  let database: TestDatabase;
  let handle: DbClientHandle;

  beforeAll(async () => {
    database = await createTestDatabase("seed");
    // db:seed connects as app_migrator.
    handle = database.migrator;
  }, 60_000);

  afterAll(async () => {
    await database?.drop();
  });

  function deps(profile: SeedDeps["profile"]) {
    const uploads: string[] = [];
    const jobs: VideoTranscodeJobPayload[] = [];
    const auth = createAuth({
      db: handle.db,
      secret: "seed-integration-test-secret-0123456789",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      rateLimitEnabled: false,
      allowPublicSignUp: true,
      requireEmailVerification: false,
      sendEmail: async () => undefined,
    });
    const seedDeps: SeedDeps = {
      db: handle.db,
      profile,
      password: "SeedIntegration!2026",
      signUp: async (input) => (await auth.api.signUpEmail({ body: input })).user.id,
      storage: { putObjectFromFile: async (key) => void uploads.push(key) },
      enqueueTranscode: async (job) => void jobs.push(job),
      makeClip: async (_n, outPath) => writeFile(outPath, Buffer.alloc(2048, 1)),
    };
    return { seedDeps, uploads, jobs };
  }

  it("creates the demo workspace with five users, one project and two deliverables", async () => {
    const { seedDeps, uploads, jobs } = deps("demo");
    const result = await runSeed(seedDeps);
    await database.analyze();
    expect(result.created).toBe(true);

    expect(await count(handle, workspaces)).toBe(1);
    expect(await count(handle, users)).toBe(5);
    expect(await count(handle, workspaceMembers)).toBe(5);
    expect(await count(handle, clients)).toBe(1);
    expect(await count(handle, projects)).toBe(1);
    expect(await count(handle, projectMemberAssignments)).toBe(3);
    expect(await count(handle, clientProjectAccess)).toBe(1);
    expect(await count(handle, tasks)).toBe(2);
    expect(await count(handle, deliverables)).toBe(2);
    expect(await count(handle, workflowStatuses)).toBeGreaterThan(0);

    const members = await handle.db
      .select({ email: users.email, role: workspaceMembers.role, clientId: workspaceMembers.clientId, verified: users.emailVerified })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId));
    expect(new Map(members.map((m) => [m.email, m.role]))).toEqual(
      new Map(SEED_USERS.map((u) => [u.email, u.role])),
    );
    expect(members.every((m) => m.verified)).toBe(true);
    expect(members.filter((m) => m.clientId !== null).map((m) => m.role)).toEqual(["client_reviewer"]);

    const [grant] = await handle.db
      .select({ projectName: projects.name })
      .from(clientProjectAccess)
      .innerJoin(projects, eq(projects.id, clientProjectAccess.projectId));
    expect(grant?.projectName).toBe("Spring Launch");

    const versions = await handle.db
      .select({
        id: versionsTable.id,
        deliverable: deliverables.name,
        number: versionsTable.versionNumber,
        processing: versionsTable.processingStatus,
        originalKey: versionsTable.originalKey,
      })
      .from(versionsTable)
      .innerJoin(deliverables, eq(deliverables.id, versionsTable.deliverableId))
      .orderBy(deliverables.name, versionsTable.versionNumber);
    expect(versions.map((v) => [v.deliverable, v.number])).toEqual([
      ["Hero film 60s", 1],
      ["Hero film 60s", 2],
      ["Reel 1 – 9:16", 1],
    ]);
    // Left for the worker to finish.
    expect(versions.every((v) => v.processing === "processing")).toBe(true);
    expect(uploads).toEqual(versions.map((v) => v.originalKey));
    expect(jobs.map((j) => j.versionId)).toEqual(versions.map((v) => v.id));
    expect(jobs.every((j) => j.workspaceId === result.workspaceId)).toBe(true);
    expect(result.versionIds).toEqual(versions.map((v) => v.id));

    const [audit] = await handle.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "seed.completed"));
    expect(audit?.metadata).toMatchObject({ profile: "demo", users: 5, versions: 3 });
  }, 60_000);

  it("uses realistic copy with no placeholder words", async () => {
    const rows = [
      ...(await handle.db.select({ name: workspaces.name, slug: workspaces.slug }).from(workspaces)),
      ...(await handle.db.select({ name: users.name }).from(users)),
      ...(await handle.db.select({ name: clients.name, company: clients.company }).from(clients)),
      ...(await handle.db.select({ name: projects.name, d: projects.description }).from(projects)),
      ...(await handle.db.select({ t: tasks.title, d: tasks.description }).from(tasks)),
      ...(await handle.db.select({ t: deliverables.name }).from(deliverables)),
      ...(await handle.db.select({ t: comments.plainText }).from(comments)),
      ...(await handle.db.select({ t: reviewDecisions.reason }).from(reviewDecisions)),
      ...(await handle.db.select({ t: guestIdentities.displayName }).from(guestIdentities)),
      ...(await handle.db.select({ t: shareLinks.label }).from(shareLinks)),
    ];
    const offending = rows.flatMap(seededStrings).filter((s) => PLACEHOLDER_WORDS.test(s));
    expect(offending).toEqual([]);
  });

  it("leaves the hero film with a closed, approved review history", async () => {
    const userId = async (email: string) =>
      (await handle.db.select({ id: users.id }).from(users).where(eq(users.email, email)))[0]!.id;
    const [pm, editor, client] = await Promise.all(
      ["daniel", "priya", "sofia"].map((name) => userId(`${name}@starship.test`)),
    );

    const [hero] = await handle.db
      .select()
      .from(deliverables)
      .where(eq(deliverables.name, "Hero film 60s"));
    const [v1, v2] = await handle.db
      .select()
      .from(versionsTable)
      .where(eq(versionsTable.deliverableId, hero!.id))
      .orderBy(versionsTable.versionNumber);
    expect(hero).toMatchObject({
      status: "approved",
      currentVersionId: v2!.id,
      payableEditorId: editor,
      deliveredAt: null,
    });
    expect(v1).toMatchObject({ reviewStatus: "superseded", isClientVisible: false });
    expect(v2).toMatchObject({ reviewStatus: "approved", isClientVisible: true });

    const requests = await handle.db.select().from(reviewRequests).orderBy(reviewRequests.createdAt);
    expect(
      requests.map((r) => [r.versionId, r.stage, r.isFinal, r.statusBefore, r.status]),
    ).toEqual([
      [v1!.id, "internal", false, "draft", "changes_requested"],
      [v2!.id, "internal", false, "draft", "approved"],
      [v2!.id, "client", true, "internal_approved", "approved"],
    ]);
    expect(requests.every((r) => r.closedAt !== null)).toBe(true);

    const decisions = await handle.db
      .select()
      .from(reviewDecisions)
      .orderBy(reviewDecisions.createdAt);
    expect(decisions.map((d) => [d.decision, d.decidedByKind, d.decidedById])).toEqual([
      ["request_changes", "member", pm],
      ["approve", "member", pm],
      ["approve", "client", client],
    ]);

    // Invariant 6: the uploader never reviews their own version.
    const seats = await handle.db.select().from(reviewRequestReviewers);
    expect(seats.map((s) => s.userId)).not.toContain(editor);
    const onClientRequest = seats.filter((s) => s.requestId === requests[2]!.id);
    expect(new Map(onClientRequest.map((s) => [s.userId ?? s.guestEmail, s.state]))).toEqual(
      new Map([
        [client, "approved"],
        ["owen@nimbusfoods.test", "pending"],
      ]),
    );

    const [guest] = await handle.db.select().from(guestIdentities);
    expect(guest).toMatchObject({ email: "owen@nimbusfoods.test" });
    expect(guest!.verifiedAt).not.toBeNull();

    const notes = await handle.db.select().from(comments).orderBy(comments.createdAt);
    expect(notes.map((c) => [c.versionId, c.audience, c.authorUserId ?? c.guestIdentityId])).toEqual(
      [
        [v1!.id, "internal", pm],
        [v1!.id, "internal", editor],
        [v2!.id, "client", guest!.id],
        [v2!.id, "client", client],
      ],
    );
    expect(notes[1]!.parentId).toBe(notes[0]!.id);
    expect(notes[0]!.frame).toBe(40);

    expect(await count(handle, editorLedgerEntries)).toBe(0);
  });

  it("leaves the reel as a draft that nobody has been asked to review", async () => {
    const [reel] = await handle.db
      .select()
      .from(deliverables)
      .where(eq(deliverables.name, "Reel 1 – 9:16"));
    const [version, ...others] = await handle.db
      .select()
      .from(versionsTable)
      .where(eq(versionsTable.deliverableId, reel!.id));
    expect(others).toEqual([]);
    expect(reel).toMatchObject({ status: "draft", currentVersionId: version!.id });
    expect(version).toMatchObject({ reviewStatus: "draft", isClientVisible: false });
    expect(
      await handle.db.$count(reviewRequests, eq(reviewRequests.deliverableId, reel!.id)),
    ).toBe(0);
  });

  /**
   * Behaviour change at A5.3b (ROADMAP): today any editor may upload to any
   * project; `authorize` requires a project assignment or an assigned task.
   */
  it("lets assigned staff upload to Spring Launch, and no unassigned editor", async () => {
    const [project] = await handle.db.select().from(projects);
    const repo = createRepository(handle.db).scoped({ workspaceId: project!.workspaceId });
    const upload = async (userId: string) => {
      const actor = await loadActor(repo, { userId });
      const ctx = await loadPolicyContext(repo, actor!, { projectIds: [project!.id] });
      return authorize(ctx, { kind: "project", id: project!.id }, "upload");
    };
    const seeded = async (name: string) =>
      (await handle.db.select().from(users).where(eq(users.email, `${name}@starship.test`)))[0]!.id;

    expect(await upload(await seeded("priya"))).toEqual({ allow: true });
    expect(await upload(await seeded("tom"))).toEqual({ allow: true });

    const userId = "unassigned-editor";
    await handle.db.insert(users).values({ id: userId, name: "Noah Becker", email: "noah@starship.test" });
    await handle.db
      .insert(workspaceMembers)
      .values({ id: "m-noah", workspaceId: project!.workspaceId, userId, role: "editor" });
    try {
      expect(await upload(userId)).toMatchObject({ allow: false, status: 404, reason: "not_member" });
    } finally {
      await handle.db.delete(users).where(eq(users.id, userId));
    }
  });

  it("is a no-op on a second run", async () => {
    const { seedDeps, uploads, jobs } = deps("demo");
    const result = await runSeed(seedDeps);
    expect(result.created).toBe(false);
    expect(uploads).toEqual([]);
    expect(jobs).toEqual([]);
    expect(await count(handle, users)).toBe(5);
    expect(await count(handle, versionsTable)).toBe(3);
  });

  it("e2e profile seeds workspace, users and project only", async () => {
    await resetDatabase(database.urls.migrator);
    await database.analyze();
    const { seedDeps, uploads, jobs } = deps("e2e");
    seedDeps.storage = undefined;
    seedDeps.enqueueTranscode = undefined;
    seedDeps.makeClip = undefined;
    const result = await runSeed(seedDeps);
    await database.analyze();

    expect(result.created).toBe(true);
    const [ws] = await handle.db.select().from(workspaces);
    expect(ws?.slug).toBe(SEED_WORKSPACE.slug);
    // The demo owner can pay: the plan has a price.
    expect(ws?.planConfig).toMatchObject({ priceCents: 9900, currency: "USD", storagePricePerGbCents: 500 });
    expect(await count(handle, users)).toBe(5);
    expect(await count(handle, projects)).toBe(1);
    expect(await count(handle, tasks)).toBe(0);
    expect(await count(handle, deliverables)).toBe(0);
    expect(await count(handle, versionsTable)).toBe(0);
    expect(uploads).toEqual([]);
    expect(jobs).toEqual([]);
  }, 60_000);
});
