/**
 * CV0: a mention in a channel notifies (and emails) only people who can open
 * that channel, and matches whole names. Before the fix every staff member of
 * the workspace was matched by name, so a project channel's name and the start
 * of its messages reached people outside the project.
 */
import { createAuth, createRedisClient } from "@repo/auth";
import {
  channels,
  createDb,
  eq,
  generateId,
  inArray,
  invitations,
  notifications,
  projectMemberAssignments,
  projects,
  sessions,
  tasks,
  users,
  workflowStatuses,
  workspaceMembers,
  workspaces,
  testDatabaseUrls,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliverAll } from "../test/consume.js";
import { createMailbox, signUpInvited } from "../test/invited-user.js";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";
import { toAuthRedisAdapter } from "./services/redis-adapter.js";

type Role = "agency_owner" | "project_manager" | "editor" | "scriptwriter";

describe("CV0: chat mentions respect channel access", () => {
  const dbHandle = createDb(testDatabaseUrls().runtime);
  const redis = createRedisClient(process.env.REDIS_URL ?? "redis://localhost:6379");
  const runTag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const workspaceId = `ws-cv0-${runTag}`;
  const workspaceSlug = `cv0-studio-${runTag}`;
  const projectId = `proj-cv0-${runTag}`;
  const otherProjectId = `proj-cv0b-${runTag}`;
  const password = "Cv0Password!123";
  const mailbox = createMailbox();
  const queuedEmails: Array<{ to: string; userId: string; subject: string; body: string }> = [];

  const domainConfig: DomainConfig = {
    nodeEnv: "test",
    rootDomain: "localhost",
    appDomain: "localhost",
    apiDomain: "localhost",
    realtimeDomain: "localhost",
    appUrl: "http://localhost:3000",
    apiUrl: "http://localhost:4000",
  };

  const people = {
    owner: { name: "Olivia Owner", role: "agency_owner" as Role },
    pm: { name: "Pat Manager", role: "project_manager" as Role },
    sam: { name: "Sam Reed", role: "editor" as Role }, // assigned to the project
    samantha: { name: "Samantha Cole", role: "editor" as Role }, // assigned to the project
    outsider: { name: "Ollie Outsider", role: "editor" as Role }, // no assignment, no task
    tasker: { name: "Tara Tasker", role: "scriptwriter" as Role }, // only a task in the project
    elsewhere: { name: "Ellis Elsewhere", role: "editor" as Role }, // assigned to another project
  };
  type Key = keyof typeof people;
  const ids = {} as Record<Key, { userId: string; memberId: string; cookie: string; email: string }>;
  let app: Awaited<ReturnType<typeof buildApiServer>>;
  let projectChannelId = "";
  let workspaceChannelId = "";

  /** Sends a message, and delivers what it tells. */
  const post = async (as: Key, channelId: string, body: string) => {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/channels/${channelId}/messages`,
      headers: { cookie: ids[as].cookie, "x-workspace-slug": workspaceSlug },
      payload: { body },
    });
    await deliverAll(dbHandle, workspaceId, (mail) => {
      if (mail.userId !== null) queuedEmails.push({ to: mail.to, userId: mail.userId, subject: mail.subject, body: mail.body });
    });
    return response;
  };
  const mentionRows = (who: Key) =>
    dbHandle.db
      .select({ id: notifications.id, title: notifications.title, body: notifications.body })
      .from(notifications)
      .where(eq(notifications.userId, ids[who].userId));
  const emailsTo = (who: Key) => queuedEmails.filter((mail) => mail.userId === ids[who].userId);

  beforeAll(async () => {
    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: "cv0-integration-test-secret-0123456789abcdef",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      sendEmail: mailbox.send,
    });
    app = await buildApiServer({
      db: dbHandle.db,
      auth,
      domainConfig,
      sendEmail: async () => undefined,
      redis,
      rateLimitMax: 500,
      publishChatEvent: async () => undefined,
    });

    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: "CV0 Studio",
      slug: workspaceSlug,
      status: "active",
      payoutsEnabled: false,
    });
    const seedId = generateId();
    await dbHandle.db.insert(users).values({
      id: seedId,
      name: "CV0 Seed",
      email: `cv0-seed-${runTag}@example.com`,
      emailVerified: true,
    });
    const expires = new Date(Date.now() + 7 * 86400000);
    const keys = Object.keys(people) as Key[];
    for (const key of keys) {
      await dbHandle.db.insert(invitations).values({
        id: generateId(),
        workspaceId,
        email: `cv0-${key}-${runTag}@example.com`,
        role: people[key].role,
        status: "pending",
        expiresAt: expires,
        inviterId: seedId,
      });
    }
    for (const key of keys) {
      const email = `cv0-${key}-${runTag}@example.com`;
      const cookie = (
        await signUpInvited(app, dbHandle.db, mailbox, {
          email,
          password,
          name: people[key].name,
          workspaceId,
          headers: { origin: "http://localhost:3000" },
        })
      ).cookie;
      const [user] = await dbHandle.db.select().from(users).where(eq(users.email, email)).limit(1);
      const memberId = generateId();
      await dbHandle.db.insert(workspaceMembers).values({
        id: memberId,
        workspaceId,
        userId: user!.id,
        role: people[key].role,
        employmentType: "in_house",
      });
      ids[key] = { userId: user!.id, memberId, cookie, email };
    }

    await dbHandle.db.insert(projects).values([
      { id: projectId, workspaceId, name: "Private Launch", status: "active" },
      { id: otherProjectId, workspaceId, name: "Other Project", status: "active" },
    ]);
    await dbHandle.db.insert(projectMemberAssignments).values([
      { id: generateId(), workspaceId, projectId, memberId: ids.sam.memberId },
      { id: generateId(), workspaceId, projectId, memberId: ids.samantha.memberId },
      { id: generateId(), workspaceId, projectId: otherProjectId, memberId: ids.elsewhere.memberId },
    ]);
    const statusId = generateId();
    await dbHandle.db.insert(workflowStatuses).values({
      id: statusId,
      workspaceId,
      label: "To do",
      systemCategory: "backlog",
      position: 0,
      isDefault: true,
    });
    await dbHandle.db.insert(tasks).values({
      id: generateId(),
      workspaceId,
      projectId,
      statusId,
      assigneeId: ids.tasker.userId,
      title: "Write the opening",
    });

    const projectChannel = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/channels",
      headers: { cookie: ids.owner.cookie, "x-workspace-slug": workspaceSlug },
      payload: { kind: "project", name: "secret-launch", projectId },
    });
    expect(projectChannel.statusCode).toBe(201);
    projectChannelId = projectChannel.json<{ channel: { id: string } }>().channel.id;
    const workspaceChannel = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/channels",
      headers: { cookie: ids.owner.cookie, "x-workspace-slug": workspaceSlug },
      payload: { kind: "workspace", name: "general" },
    });
    expect(workspaceChannel.statusCode).toBe(201);
    workspaceChannelId = workspaceChannel.json<{ channel: { id: string } }>().channel.id;
  });

  afterAll(async () => {
    const userRows = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, [`cv0-seed-${runTag}@example.com`, ...Object.values(ids).map((p) => p.email)]));
    const userIds = userRows.map((u) => u.id);
    await dbHandle.db.delete(notifications).where(eq(notifications.workspaceId, workspaceId));
    await dbHandle.db.delete(channels).where(eq(channels.workspaceId, workspaceId));
    await dbHandle.db.delete(tasks).where(eq(tasks.workspaceId, workspaceId));
    await dbHandle.db.delete(workflowStatuses).where(eq(workflowStatuses.workspaceId, workspaceId));
    await dbHandle.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.workspaceId, workspaceId));
    await dbHandle.db.delete(projects).where(eq(projects.workspaceId, workspaceId));
    await dbHandle.db.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));
    await dbHandle.db.delete(invitations).where(eq(invitations.workspaceId, workspaceId));
    await dbHandle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    if (userIds.length > 0) {
      await dbHandle.db.delete(sessions).where(inArray(sessions.userId, userIds));
      await dbHandle.db.delete(users).where(inArray(users.id, userIds));
    }
    await app.close();
    await redis.quit();
    await dbHandle.pool.end();
  });

  it("does not notify or email someone who cannot open the project channel", async () => {
    const sent = await post("owner", projectChannelId, "Heads up @Ollie Outsider and @Ellis, the cut is in #secret-launch.");
    expect(sent.statusCode).toBe(201);
    for (const who of ["outsider", "elsewhere"] as const) {
      expect(await mentionRows(who), `${who} notifications`).toHaveLength(0);
      expect(emailsTo(who), `${who} emails`).toHaveLength(0);
    }
  });

  it("still notifies people who can open the channel: assigned, task only, owner, PM", async () => {
    const sent = await post("owner", projectChannelId, "Review please @Sam Reed @Tara @Pat Manager");
    expect(sent.statusCode).toBe(201);
    for (const who of ["sam", "tasker", "pm"] as const) {
      const rows = await mentionRows(who);
      expect(rows.filter((r) => r.title.includes("mentioned you")), `${who} notifications`).toHaveLength(1);
    }
    // Sam is not a prefix match for Samantha, who is assigned but not named here.
    expect(await mentionRows("samantha")).toHaveLength(0);
  });

  it("matches whole names: @Samantha does not notify Sam", async () => {
    const before = (await mentionRows("sam")).length;
    const sent = await post("owner", projectChannelId, "@Samantha can you take this one?");
    expect(sent.statusCode).toBe(201);
    expect(await mentionRows("samantha")).toHaveLength(1);
    expect(await mentionRows("sam")).toHaveLength(before);
  });

  it("still reaches every staff member in a workspace-wide channel", async () => {
    const sent = await post("owner", workspaceChannelId, "All hands, @Ollie Outsider please join.");
    expect(sent.statusCode).toBe(201);
    expect(await mentionRows("outsider")).toHaveLength(1);
  });
});
