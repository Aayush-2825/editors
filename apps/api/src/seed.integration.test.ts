import { writeFile } from "node:fs/promises";
import { createAuth } from "@repo/auth";
import {
  auditLogs,
  clientProjectAccess,
  clients,
  createDb,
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
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SEED_USERS, SEED_WORKSPACE } from "./scripts/seed-data.js";
import { runSeed, type SeedDeps } from "./scripts/seed.js";
import type { VideoTranscodeJobPayload } from "./services/video-queue.js";

/**
 * Runs the seed against its own throwaway database on the dev Postgres
 * server, so `pnpm test` never touches the dev database.
 */
const serverUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace";
const testDbName = `codec_seed_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const testDbUrl = (() => {
  const url = new URL(serverUrl);
  url.pathname = `/${testDbName}`;
  return url.toString();
})();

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
  const admin = createDb(serverUrl, { max: 1 });
  let handle: DbClientHandle;

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${testDbName}"`);
    await resetDatabase(testDbUrl);
    handle = createDb(testDbUrl);
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
    await admin.pool.query(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
    await admin.close();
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

  it("creates the demo workspace with five users, one project and a two-version deliverable", async () => {
    const { seedDeps, uploads, jobs } = deps("demo");
    const result = await runSeed(seedDeps);
    expect(result.created).toBe(true);

    expect(await count(handle, workspaces)).toBe(1);
    expect(await count(handle, users)).toBe(5);
    expect(await count(handle, workspaceMembers)).toBe(5);
    expect(await count(handle, clients)).toBe(1);
    expect(await count(handle, projects)).toBe(1);
    expect(await count(handle, projectMemberAssignments)).toBe(3);
    expect(await count(handle, clientProjectAccess)).toBe(1);
    expect(await count(handle, tasks)).toBe(2);
    expect(await count(handle, deliverables)).toBe(1);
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
      .select()
      .from(versionsTable)
      .orderBy(versionsTable.versionNumber);
    expect(versions.map((v) => v.versionNumber)).toEqual([1, 2]);
    expect(new Set(versions.map((v) => v.deliverableId)).size).toBe(1);
    expect(versions.every((v) => v.processingStatus === "processing" && !v.isClientVisible)).toBe(true);
    expect(uploads).toEqual(versions.map((v) => v.originalKey));
    expect(jobs.map((j) => j.versionId)).toEqual(versions.map((v) => v.id));
    expect(jobs.every((j) => j.workspaceId === result.workspaceId)).toBe(true);

    const [audit] = await handle.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "seed.completed"));
    expect(audit?.metadata).toMatchObject({ profile: "demo", users: 5, versions: 2 });
  }, 60_000);

  it("uses realistic copy with no placeholder words", async () => {
    const rows = [
      ...(await handle.db.select({ name: workspaces.name, slug: workspaces.slug }).from(workspaces)),
      ...(await handle.db.select({ name: users.name }).from(users)),
      ...(await handle.db.select({ name: clients.name, company: clients.company }).from(clients)),
      ...(await handle.db.select({ name: projects.name, d: projects.description }).from(projects)),
      ...(await handle.db.select({ t: tasks.title, d: tasks.description }).from(tasks)),
      ...(await handle.db.select({ t: deliverables.name }).from(deliverables)),
    ];
    const offending = rows.flatMap(seededStrings).filter((s) => PLACEHOLDER_WORDS.test(s));
    expect(offending).toEqual([]);
  });

  it("is a no-op on a second run", async () => {
    const { seedDeps, uploads, jobs } = deps("demo");
    const result = await runSeed(seedDeps);
    expect(result.created).toBe(false);
    expect(uploads).toEqual([]);
    expect(jobs).toEqual([]);
    expect(await count(handle, users)).toBe(5);
    expect(await count(handle, versionsTable)).toBe(2);
  });

  it("e2e profile seeds workspace, users and project only", async () => {
    await resetDatabase(testDbUrl);
    const { seedDeps, uploads, jobs } = deps("e2e");
    seedDeps.storage = undefined;
    seedDeps.enqueueTranscode = undefined;
    seedDeps.makeClip = undefined;
    const result = await runSeed(seedDeps);

    expect(result.created).toBe(true);
    const [ws] = await handle.db.select().from(workspaces);
    expect(ws?.slug).toBe(SEED_WORKSPACE.slug);
    expect(await count(handle, users)).toBe(5);
    expect(await count(handle, projects)).toBe(1);
    expect(await count(handle, tasks)).toBe(0);
    expect(await count(handle, deliverables)).toBe(0);
    expect(await count(handle, versionsTable)).toBe(0);
    expect(uploads).toEqual([]);
    expect(jobs).toEqual([]);
  }, 60_000);
});
