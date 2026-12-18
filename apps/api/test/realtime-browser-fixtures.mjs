import { createAuth } from "@repo/auth";
import {
  channels,
  clients,
  createDb,
  eq,
  generateId,
  inArray,
  sessions,
  users,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";

const databaseUrl = process.env.DATABASE_URL ?? "";
const dbUrl = new URL(databaseUrl);
if (
  !["localhost", "127.0.0.1", "::1"].includes(dbUrl.hostname) ||
  dbUrl.pathname !== "/agency_workspace"
) {
  throw new Error(
    "Browser acceptance fixtures require the local agency_workspace database; refusing any other target.",
  );
}
const secret = process.env.BETTER_AUTH_SECRET ?? "";
if (secret.length < 32) throw new Error("BETTER_AUTH_SECRET is missing or too short.");
const dbHandle = createDb(databaseUrl);
const tag = process.env.REALTIME_E2E_TAG;
if (!tag || !/^e2e-chat-[a-z0-9-]+$/.test(tag)) {
  throw new Error("REALTIME_E2E_TAG must use the e2e-chat-<unique> format.");
}
const workspaceId = `ws-${tag}`;
const workspaceSlug = tag;
const password = "BrowserRealtime!2026";
const accounts = [
  { name: "Realtime Owner", email: `${tag}-owner@example.test`, role: "agency_owner" },
  { name: "Realtime Editor", email: `${tag}-editor@example.test`, role: "editor" },
  { name: "Realtime Client", email: `${tag}-client@example.test`, role: "client_reviewer" },
];

async function cleanup() {
  await dbHandle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  const rows = await dbHandle.db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.email, accounts.map((account) => account.email)));
  if (rows.length > 0) {
    const userIds = rows.map((row) => row.id);
    await dbHandle.db.delete(sessions).where(inArray(sessions.userId, userIds));
    await dbHandle.db.delete(users).where(inArray(users.id, userIds));
  }
}

try {
  if (process.argv[2] === "cleanup") {
    await cleanup();
    console.log(JSON.stringify({ cleaned: true, workspaceSlug }));
  } else {
    const [existing] = await dbHandle.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    if (existing) throw new Error(`Fixture workspace already exists: ${workspaceSlug}`);

    const auth = createAuth({
      db: dbHandle.db,
      secret,
      baseURL: process.env.API_URL ?? "http://localhost:4000",
      appURL: process.env.APP_URL ?? "http://localhost:3000",
      rootDomain: process.env.ROOT_DOMAIN ?? "localhost",
      sendEmail: async () => undefined,
      allowPublicSignUp: true,
      rateLimitEnabled: false,
    });

    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Realtime Browser Acceptance",
      slug: workspaceSlug,
      status: "active",
      payoutsEnabled: false,
    });

    const [client] = await dbHandle.db
      .insert(clients)
      .values({ id: `client-${tag}`, workspaceId, name: "Acceptance Client" })
      .returning();
    const members = [];
    for (const account of accounts) {
      const created = await auth.api.signUpEmail({
        body: { name: account.name, email: account.email, password },
      });
      // Sign-in needs a verified address; the fixture accounts are provisioned.
      await dbHandle.db.update(users).set({ emailVerified: true }).where(eq(users.id, created.user.id));
      await dbHandle.db.insert(workspaceMembers).values({
        id: generateId(),
        workspaceId,
        userId: created.user.id,
        role: account.role,
        employmentType: account.role === "client_reviewer" ? "client_contact" : "in_house",
        clientId: account.role === "client_reviewer" ? client.id : null,
      });
      members.push({ ...account, userId: created.user.id });
    }

    const [channel] = await dbHandle.db
      .insert(channels)
      .values({
        id: generateId(),
        workspaceId,
        kind: "workspace",
        name: "general",
        createdById: members[0].userId,
      })
      .returning();

    console.log(
      JSON.stringify({
        workspaceSlug,
        workspaceId,
        channelId: channel.id,
        password,
        accounts,
      }),
    );
  }
} catch (error) {
  await cleanup().catch(() => undefined);
  throw error;
} finally {
  await dbHandle.pool.end();
}
