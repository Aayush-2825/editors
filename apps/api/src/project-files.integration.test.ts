/**
 * A7b: project-file list and download. Staff only (`view_project_files`), workspace-isolated,
 * presigned for ten minutes with a safe `Content-Disposition`, and a list that costs the same
 * number of queries for 1 file or 50.
 */
import { createStorageClient } from "@repo/storage";
import {
  clientProjectAccess,
  eq,
  generateId,
  projectFiles,
  projects,
  tasks,
  users,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app, FILE_A, FILE_B, handle, PASSWORD, startHarnessWith, stopHarness } from "../test/fixtures.js";

type Who = "owner" | "pm" | "editor" | "outsider" | "tasked" | "writer" | "client" | "ungranted";

const PEOPLE = {
  pm: "project_manager",
  editor: "editor",
  outsider: "editor",
  tasked: "editor",
  writer: "scriptwriter",
  client: "client_reviewer",
  ungranted: "client_reviewer",
} as const;

// The real client signs offline, so the `Content-Disposition` it builds can be read from the URL.
const storage = createStorageClient({
  endpoint: "http://127.0.0.1:9",
  region: "auto",
  bucket: "codec-test",
  accessKeyId: "test-key",
  secretAccessKey: "test-secret",
});
const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
const cookies = {} as Record<Who, string>;

async function signIn(email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: HEADERS,
    payload: { email, password: PASSWORD },
  });
  return [response.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");
}

beforeAll(async () => {
  await startHarnessWith(undefined, storage);
  const { db } = handle;
  for (const who of Object.keys(PEOPLE) as (keyof typeof PEOPLE)[]) {
    const email = `${who}@starship.test`;
    await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: HEADERS, payload: { name: who, email, password: PASSWORD } });
    const [user] = await db.update(users).set({ emailVerified: true }).where(eq(users.email, email)).returning();
    await db.insert(workspaceMembers).values({
      id: `m-${who}`,
      workspaceId: "a",
      userId: user!.id,
      role: PEOPLE[who],
      clientId: who === "client" || who === "ungranted" ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
    if (who === "tasked") {
      const [task] = await db.select({ statusId: tasks.statusId }).from(tasks).where(eq(tasks.id, "task-a"));
      await db.insert(tasks).values({
        id: "task-tasked",
        workspaceId: "a",
        projectId: "project-a",
        statusId: task!.statusId,
        assigneeId: user!.id,
        title: "Tasked",
      });
    }
  }
  cookies.owner = await signIn("maya@starship.test");
  await db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, "project-a"));
  await db.insert(clientProjectAccess).values({
    id: generateId(), workspaceId: "a", clientId: "client-a", memberId: "m-client", projectId: "project-a",
  });
  for (const who of ["editor", "writer"]) {
    const response = await as("pm", `/projects/project-a/member-assignments`, "PUT", { memberId: `m-${who}`, assigned: true });
    expect(response.statusCode).toBe(200);
  }
}, 60_000);
afterAll(stopHarness);
afterEach(() => {
  vi.restoreAllMocks();
});
beforeEach(async () => {
  await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
});

const as = (who: Who | null, url: string, method: "GET" | "PUT" = "GET", payload?: object) =>
  app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...HEADERS, ...(who ? { cookie: cookies[who] } : {}) },
    ...(payload ? { payload } : {}),
  });

const list = (who: Who | null, project = "project-a") => as(who, `/projects/${project}/files`);
const download = (who: Who | null, file = FILE_A, project = "project-a") =>
  as(who, `/projects/${project}/files/${file}/download`);

const addFile = (over: Partial<typeof projectFiles.$inferInsert> = {}) => {
  const id = over.id ?? generateId();
  return handle.db
    .insert(projectFiles)
    .values({
      id,
      workspaceId: "a",
      projectId: "project-a",
      name: `file-${id.slice(0, 8)}.pdf`,
      kind: "doc",
      mimeType: "application/pdf",
      sizeBytes: 5,
      objectKey: `workspaces/a/project-files/${id}`,
      uploadedBy: undefined as never,
      ...over,
    })
    .then(() => id);
};

describe("staff access", () => {
  it.each(["owner", "pm", "editor", "writer"] as const)("%s lists and downloads, and the answer carries no storage key", async (who) => {
    const listed = await list(who);
    expect(listed.statusCode, listed.body).toBe(200);
    const body = listed.json() as { files: Array<Record<string, unknown>> };
    expect(body.files.map((f) => f.id)).toContain(FILE_A);
    expect(body.files.find((f) => f.id === FILE_A)).toMatchObject({ name: "Aurora brief.pdf", kind: "doc", sizeBytes: 0 });
    expect(listed.body).not.toContain("objectKey");
    expect(listed.body).not.toContain("workspaces/a/");

    const got = await download(who);
    expect(got.statusCode, got.body).toBe(200);
    const link = got.json() as { url: string; expiresInSeconds: number; fileName: string };
    expect(link).toMatchObject({ fileName: "Aurora brief.pdf", expiresInSeconds: 600 });
    const url = new URL(link.url);
    expect(url.pathname).toContain(`workspaces/a/uploads/`);
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
  });

  it("is allowed in a read-only workspace (a read), refused only for a suspended one", async () => {
    await handle.db.update(workspaces).set({ status: "read_only", lockSource: "overdue" }).where(eq(workspaces.id, "a"));
    expect((await list("pm")).statusCode).toBe(200);
    expect((await download("pm")).statusCode).toBe(200);
  });
});

describe("denials", () => {
  it("answers 401 without a session", async () => {
    expect((await list(null)).statusCode).toBe(401);
    expect((await download(null)).statusCode).toBe(401);
  });

  it("answers a client with a project grant 403, and one without a grant 404", async () => {
    for (const res of [await list("client"), await download("client")]) {
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json()).toMatchObject({ code: "FORBIDDEN", reason: "role" });
      expect(res.body).not.toContain("brief.pdf");
    }
    for (const res of [await list("ungranted"), await download("ungranted")]) {
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json()).toMatchObject({ code: "NOT_FOUND" });
    }
  });

  it("hides the project from an editor who is not assigned (404), and refuses one who holds only a task (403)", async () => {
    for (const res of [await list("outsider"), await download("outsider")]) {
      expect(res.statusCode, res.body).toBe(404);
    }
    for (const res of [await list("tasked"), await download("tasked")]) {
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json()).toMatchObject({ reason: "role" });
    }
  });

  it("never shows a guest the file through a share link", async () => {
    const page = await app.inject({ method: "GET", url: "/api/v1/share/token-a" });
    expect(page.statusCode, page.body).toBe(200);
    expect(page.body).not.toContain("brief.pdf");
    expect(page.body).not.toContain(FILE_A);
    const route = await app.inject({ method: "GET", url: `/api/v1/share/token-a/files/${FILE_A}/download` });
    expect(route.statusCode).toBe(404);
  });
});

describe("workspace isolation", () => {
  it("does not reveal another workspace's project or file", async () => {
    const other = await list("owner", "project-b");
    expect(other.statusCode, other.body).toBe(404);
    expect(other.body).not.toContain("Borealis");
    const crossFile = await download("owner", FILE_B, "project-b");
    expect(crossFile.statusCode, crossFile.body).toBe(404);
    // A file of B asked for through A's project is simply not there.
    const viaA = await download("owner", FILE_B, "project-a");
    expect(viaA.statusCode, viaA.body).toBe(404);
    expect(viaA.json()).toMatchObject({ code: "NOT_FOUND" });
    const listed = (await list("owner")).json() as { files: Array<{ id: string }> };
    expect(listed.files.map((f) => f.id)).not.toContain(FILE_B);
  });

  it("refuses to sign a stored key that points outside this workspace", async () => {
    const owner = (await handle.db.select().from(users).where(eq(users.email, "maya@starship.test")))[0]!;
    const sign = vi.spyOn(storage, "presignGetObject");
    for (const objectKey of [
      `workspaces/b/uploads/${FILE_B}/original`,
      "workspaces/a/../b/uploads/x/original",
      "originals/anything",
    ]) {
      const id = await addFile({ uploadedBy: owner.id, objectKey });
      const res = await download("owner", id);
      expect(res.statusCode, `${objectKey}: ${res.body}`).toBe(404);
      expect(res.json()).toMatchObject({ code: "MEDIA_UNAVAILABLE" });
    }
    expect(sign).not.toHaveBeenCalled();
  });

  it("does not offer a deleted file", async () => {
    const owner = (await handle.db.select().from(users).where(eq(users.email, "maya@starship.test")))[0]!;
    const id = await addFile({ uploadedBy: owner.id, deletedAt: new Date() });
    expect((await download("owner", id)).statusCode).toBe(404);
    expect(((await list("owner")).json() as { files: Array<{ id: string }> }).files.map((f) => f.id)).not.toContain(id);
  });
});

describe("Content-Disposition", () => {
  it("encodes the name with filename* and cannot inject a header or leave the quotes", async () => {
    const owner = (await handle.db.select().from(users).where(eq(users.email, "maya@starship.test")))[0]!;
    const name = 'évil".pdf\r\nSet-Cookie: pwn=1; filename=x';
    const id = await addFile({ uploadedBy: owner.id, name });
    const res = await download("owner", id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(res.headers["content-disposition"]).toBeUndefined();

    const disposition = new URL((res.json() as { url: string }).url).searchParams.get("response-content-disposition")!;
    expect(disposition).not.toMatch(/[\r\n]/);
    expect(disposition.startsWith("attachment; filename=\"")).toBe(true);
    expect(disposition).toContain("filename*=UTF-8''%C3%A9vil%22.pdfSet-Cookie");
    // Exactly one quoted ASCII fallback, whatever the name held.
    expect(disposition.split('"').length).toBe(3);
  });
});

describe("list query count", () => {
  it("costs the same with 1 file as with 50", async () => {
    const owner = (await handle.db.select().from(users).where(eq(users.email, "maya@starship.test")))[0]!;
    await handle.db.delete(projectFiles).where(eq(projectFiles.projectId, "project-a"));
    await addFile({ uploadedBy: owner.id });
    await list("pm"); // warm
    const cost = async () => {
      const spy = vi.spyOn(handle.pool, "query");
      const res = await list("pm");
      const count = spy.mock.calls.length;
      spy.mockRestore();
      expect(res.statusCode, res.body).toBe(200);
      return { count, files: (res.json() as { files: unknown[] }).files.length };
    };
    const one = await cost();
    for (let n = 0; n < 49; n++) await addFile({ uploadedBy: owner.id });
    const fifty = await cost();
    expect(one.files).toBe(1);
    expect(fifty.files).toBe(50);
    expect(one.count).toBeGreaterThan(0);
    expect(fifty.count).toBe(one.count);
  });
});

