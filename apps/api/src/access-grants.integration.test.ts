/**
 * Who may grant access (ARCHITECTURE §5.6): only owners and PMs, and nobody more
 * than their own role allows. One block per route that grants access.
 */
import { eq, invitations, projects, tasks, users, workspaceMembers, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PASSWORD, app, handle, startHarness, stopHarness } from "../test/fixtures.js";

type Who = "owner" | "pm" | "pm2" | "editor" | "editor2" | "client";

const PEOPLE = {
  owner: "agency_owner",
  pm: "project_manager",
  pm2: "project_manager",
  editor: "editor",
  editor2: "editor",
  client: "client_reviewer",
} as const;

const cookies = {} as Record<Who, string>;
const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };

async function signIn(email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: HEADERS,
    payload: { email, password: PASSWORD },
  });
  return [response.headers["set-cookie"] ?? []]
    .flat()
    .map((entry) => entry.split(";")[0])
    .join("; ");
}

beforeAll(async () => {
  await startHarness();
  for (const who of Object.keys(PEOPLE) as Who[]) {
    if (who === "owner") continue;
    const email = `${who}@starship.test`;
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: HEADERS,
      payload: { name: who, email, password: PASSWORD },
    });
    const [user] = await handle.db.update(users).set({ emailVerified: true }).where(eq(users.email, email)).returning();
    await handle.db.insert(workspaceMembers).values({
      id: `m-${who}`,
      workspaceId: "a",
      userId: user!.id,
      role: PEOPLE[who],
      clientId: who === "client" ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
  }
  cookies.owner = await signIn("maya@starship.test");
  await handle.db.insert(projects).values({ id: "project-other", workspaceId: "a", name: "Unassigned" });
}, 60_000);
afterAll(stopHarness);

/** Each test starts from the same roles and an active workspace. */
beforeEach(async () => {
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
});

const as = (who: Who, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({
    method,
    url: url.startsWith("/api/") ? url : `/api/v1/workspace${url}`,
    headers: { ...HEADERS, cookie: cookies[who] },
    ...(payload ? { payload } : {}),
  });

async function roleOf(who: Who) {
  const [row] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, `m-${who}`));
  return row?.role;
}

async function workspaceStatus() {
  const [row] = await handle.db.select().from(workspaces).where(eq(workspaces.id, "a"));
  return row!.status;
}

/** Refused on purpose: a 400 or a 500 would hide a broken route or payload. */
const refused = (statusCode: number) => expect([403, 404]).toContain(statusCode);

describe("project assignments", () => {
  const body = { memberId: "m-editor2", assigned: true };

  it("PUT member-assignments: owners and PMs only", async () => {
    refused((await as("editor", "PUT", "/projects/project-a/member-assignments", body)).statusCode);
    refused((await as("client", "PUT", "/projects/project-a/member-assignments", body)).statusCode);
    expect((await as("pm", "PUT", "/projects/project-a/member-assignments", body)).statusCode).toBe(200);
  });

  it("POST claim: an editor cannot assign themselves", async () => {
    refused((await as("editor", "POST", "/projects/project-other/claim")).statusCode);
  });
});

describe("task assignees (an assignee gains access to the project)", () => {
  it("POST tasks: an editor cannot create a task assigned to someone", async () => {
    const [assignee] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "m-editor"));
    const response = await as("editor", "POST", "/tasks", {
      projectId: "project-other",
      title: "Self-assigned",
      assigneeId: assignee!.userId,
    });
    refused(response.statusCode);
  });

  it("PATCH tasks: an editor cannot change who a task is assigned to", async () => {
    const [assignee] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "m-editor2"));
    const [task] = await handle.db.select().from(tasks).where(eq(tasks.id, "task-a"));
    const response = await as("editor", "PATCH", "/tasks/task-a", {
      assigneeId: assignee!.userId,
      expectedRowVersion: task!.rowVersion,
    });
    refused(response.statusCode);
  });
});

describe("client grants", () => {
  it("PUT projects/:id/client-access: owners and PMs only", async () => {
    const body = { memberId: "m-client", granted: true };
    refused((await as("editor", "PUT", "/projects/project-a/client-access", body)).statusCode);
    refused((await as("client", "PUT", "/projects/project-a/client-access", body)).statusCode);
    expect((await as("pm", "PUT", "/projects/project-a/client-access", body)).statusCode).toBe(200);
  });

  it("PUT members/:id/client-access: owners and PMs only", async () => {
    const body = { projectIds: ["project-a"] };
    refused((await as("editor", "PUT", "/members/m-client/client-access", body)).statusCode);
    refused((await as("client", "PUT", "/members/m-client/client-access", body)).statusCode);
    expect((await as("pm", "PUT", "/members/m-client/client-access", body)).statusCode).toBe(200);
  });
});

describe("invitations and roles (workspace routes)", () => {
  const invite = (role: string) => ({ email: `new-${role}@starship.test`, role });

  it("POST invitations: a PM invites lesser roles only", async () => {
    refused((await as("editor", "POST", "/invitations", invite("editor"))).statusCode);
    refused((await as("pm", "POST", "/invitations", invite("project_manager"))).statusCode);
    refused((await as("pm", "POST", "/invitations", invite("agency_owner"))).statusCode);
  });

  it("PATCH members/:id/role: nobody grants themselves or others more than allowed", async () => {
    refused((await as("editor", "PATCH", "/members/m-editor/role", { role: "project_manager" })).statusCode);
    refused((await as("pm", "PATCH", "/members/m-pm/role", { role: "agency_owner" })).statusCode);
    refused((await as("pm", "PATCH", "/members/m-editor/role", { role: "project_manager" })).statusCode);
    expect(await roleOf("editor")).toBe("editor");
  });

  it("DELETE members/:id: a PM cannot remove another PM or the owner", async () => {
    refused((await as("pm", "DELETE", "/members/m-pm2")).statusCode);
    refused((await as("pm", "DELETE", "/members/member-a")).statusCode);
    refused((await as("editor", "DELETE", "/members/m-editor2")).statusCode);
  });
});

describe("cancelling an invitation follows the rule for sending it", () => {
  async function pending(id: string, role: "agency_owner" | "project_manager" | "editor") {
    const [owner] = await handle.db.select().from(users).where(eq(users.email, "maya@starship.test"));
    await handle.db.insert(invitations).values({
      id,
      workspaceId: "a",
      email: `${id}@starship.test`,
      role,
      inviterId: owner!.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  }
  const statusOf = async (id: string) =>
    (await handle.db.select().from(invitations).where(eq(invitations.id, id)))[0]!.status;
  const cancel = (who: Who, id: string) => as(who, "DELETE", `/invitations/${id}`);

  it("a PM cancels lesser roles only; an owner cancels any", async () => {
    for (const [id, role] of [["inv-owner", "agency_owner"], ["inv-pm", "project_manager"]] as const) {
      await pending(id, role);
      expect((await cancel("pm", id)).statusCode).toBe(403);
      expect(await statusOf(id)).toBe("pending");
      expect((await cancel("owner", id)).statusCode).toBe(200);
      expect(await statusOf(id)).toBe("canceled");
    }
    await pending("inv-editor", "editor");
    expect((await cancel("editor", "inv-editor")).statusCode).toBe(403);
    expect((await cancel("client", "inv-editor")).statusCode).toBe(403);
    expect((await cancel("pm", "inv-editor")).statusCode).toBe(200);
  });

  /** D17: in a workspace a platform admin is only the member they are. */
  it("a platform admin who is an editor cannot cancel or list", async () => {
    await pending("inv-admin", "editor");
    const [member] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "m-editor2"));
    await handle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.id, member!.userId));
    try {
      expect((await cancel("editor2", "inv-admin")).statusCode).toBe(403);
      expect((await as("editor2", "GET", "/invitations")).statusCode).toBe(403);
      expect(await statusOf("inv-admin")).toBe("pending");
    } finally {
      await handle.db.update(users).set({ isPlatformAdmin: false }).where(eq(users.id, member!.userId));
    }
  });
});

describe("outside access", () => {
  it("POST share-links: owners and PMs only", async () => {
    refused((await as("editor", "POST", "/share-links", { scope: "video", assetId: "asset-a" })).statusCode);
  });

  it("PATCH visibility and download-access: owners and PMs only", async () => {
    refused((await as("editor", "PATCH", "/videos/versions/version-a/visibility", { isClientVisible: true })).statusCode);
    refused(
      (await as("editor", "PATCH", "/videos/versions/version-a/download-access", { clientDownloadEnabled: true }))
        .statusCode,
    );
  });
});

/**
 * The sign-in library's organization endpoints write the same tables. They are
 * off (`DISABLED_AUTH_PATHS`), so each answers 404 and nothing changes.
 */
describe("/api/auth/organization", () => {
  const ORG = "/api/auth/organization";
  const status = async (who: Parameters<typeof as>[0], path: string, payload: object) =>
    (await as(who, "POST", `${ORG}/${path}`, payload)).statusCode;

  it("refuses editors and clients", async () => {
    for (const who of ["editor", "client"] as const) {
      const invitation = { organizationId: "a", email: `${who}-invitee@starship.test`, role: "editor" };
      expect(await status(who, "invite-member", invitation)).toBe(404);
    }
    const promotion = { organizationId: "a", memberId: "m-editor", role: "project_manager" };
    expect(await status("editor", "update-member-role", promotion)).toBe(404);
  });

  it("refuses a PM granting the owner role", async () => {
    const promotion = { organizationId: "a", memberId: "m-pm", role: "agency_owner" };
    expect(await status("pm", "update-member-role", promotion)).toBe(404);
  });

  it("invite-member: a PM cannot invite a PM", async () => {
    const invitation = { organizationId: "a", email: "second-pm@starship.test", role: "project_manager" };
    expect(await status("pm", "invite-member", invitation)).toBe(404);
  });

  it("update-member-role: a PM cannot make an editor a PM", async () => {
    const promotion = { organizationId: "a", memberId: "m-editor2", role: "project_manager" };
    expect(await status("pm", "update-member-role", promotion)).toBe(404);
    expect(await roleOf("editor2")).toBe("editor");
  });

  it("remove-member: a PM cannot remove another PM", async () => {
    expect(await status("pm", "remove-member", { organizationId: "a", memberIdOrEmail: "m-pm2" })).toBe(404);
    expect(await roleOf("pm2")).toBe("project_manager");
  });

  it("update: an owner cannot lift their own billing lock", async () => {
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    expect(await status("owner", "update", { organizationId: "a", data: { status: "active" } })).toBe(404);
    expect(await workspaceStatus()).toBe("read_only");
  });
});
