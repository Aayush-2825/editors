/**
 * B2b-2: cursor pagination of the remaining lists (team, project members and
 * files, share links, invoices, payouts, portal, share page, comments). Every
 * list is checked against an oracle: all candidate rows in list order, filtered
 * one at a time by `authorize` where the row is a resource of its own.
 */
import {
  authorize,
  loadActor,
  loadPolicyContext,
  type Actor,
  type PolicyRefs,
  type ResourceRef,
} from "@repo/authz";
import { createRepository } from "@repo/db";
import {
  clientProjectAccess,
  clients,
  comments,
  deliverables,
  editorLedgerEntries,
  eq,
  invitations,
  payoutRequests,
  projectFiles,
  projectMemberAssignments,
  projects,
  shareLinks,
  tasks,
  users,
  versions,
  workspaceInvoices,
  workspaceMembers,
} from "@repo/db/testing";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  analyzeTestDatabase,
  app,
  cookie as ownerCookie,
  handle,
  inviteUser,
  PASSWORD,
  startHarness,
  stopHarness,
} from "../test/fixtures.js";

type Who = "owner" | "pm" | "editor" | "client" | "guest";
type Row = Record<string, unknown> & { id: string };

const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
const cookies = {} as Record<Who, string>;
const userIds = {} as Record<"pm" | "editor" | "client", string>;
const pad = (n: number) => String(n).padStart(2, "0");
const range = (count: number) => Array.from({ length: count }, (_, n) => n);
/** The project of the client and of the editor's task. */
const P = "p00";
const SECRET_FOLDER = "Quokka internal cuts";
const SECRET_NAME = "Wombat internal cut";
/** The version whose comments are listed; under the editor's task. */
const VERSION = "v00";

async function signIn(email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: HEADERS,
    payload: { email, password: PASSWORD },
  });
  return [response.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");
}

/** `path` starting with `/share` is the public route; all others are of the workspace. */
const get = (who: Who, path: string) =>
  app.inject({
    method: "GET",
    url: path.startsWith("/share/") ? `/api/v1${path}` : `/api/v1/workspace${path}`,
    headers: { ...HEADERS, cookie: cookies[who] },
  });

const withQuery = (path: string, query: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, String(value));
  return `${path}${path.includes("?") ? "&" : "?"}${search.toString()}`;
};

/** One paged list: where its rows are and how its next page is asked for. */
interface List {
  readonly path: string;
  readonly key: string;
  readonly cursor?: string;
  readonly next?: string;
}

const MEMBERS: List = { path: "/members", key: "members" };
const INVITATIONS: List = { path: "/invitations", key: "invitations" };
const CLIENTS: List = { path: "/clients", key: "clients" };
const PROJECT_MEMBERS: List = { path: `/projects/${P}/members`, key: "members" };
const FILES: List = { path: `/projects/${P}/files`, key: "files" };
const LINKS: List = { path: `/share-links?projectId=${P}`, key: "shareLinks" };
const INVOICES: List = { path: "/billing/invoices", key: "invoices" };
const LEDGER: List = { path: "/payouts/summary", key: "ledgerEntries", cursor: "ledgerCursor", next: "ledgerNextCursor" };
const REQUESTS: List = { path: "/payouts/summary", key: "requests", cursor: "requestsCursor", next: "requestsNextCursor" };
const PORTAL: List = { path: "/portal", key: "deliverables" };
const SHARE: List = { path: "/share/share-project", key: "deliverables" };
const SHARE_FOLDER: List = { path: "/share/share-folder", key: "deliverables" };
const COMMENTS: List = { path: `/videos/versions/${VERSION}/comments`, key: "comments" };

async function page(who: Who, list: List, limit: number, cursor?: string) {
  const response = await get(who, withQuery(list.path, { limit, [list.cursor ?? "cursor"]: cursor }));
  expect(response.statusCode, response.body).toBe(200);
  const body = response.json() as Record<string, unknown>;
  const next = body[list.next ?? "nextCursor"] as string | null;
  expect(next === null || typeof next === "string", `${list.path} has no ${list.next ?? "nextCursor"}`).toBe(true);
  return { rows: body[list.key] as Row[], next, body: response.body };
}

/** Every page of a list. Each page but the last must be full, and none empty. */
async function walk(who: Who, list: List, limit: number) {
  const rows: Row[] = [];
  const bodies: string[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 500; n += 1) {
    const got = await page(who, list, limit, cursor);
    bodies.push(got.body);
    rows.push(...got.rows);
    if (got.next === null) {
      if (n > 0) expect(got.rows.length).toBeGreaterThan(0);
      return { rows, bodies, ids: rows.map((row) => row.id) };
    }
    expect(got.rows.length).toBe(limit);
    cursor = got.next;
  }
  throw new Error("the list never ended");
}

const sqlIds = async (sql: string) => (await handle.pool.query<{ id: string }>(sql)).rows.map((row) => row.id);

const REF_KEY = { deliverable: "deliverableIds", comment: "commentIds", payout_request: "payoutRequestIds" } as const;

async function actorOf(who: Who, linkId: string): Promise<Actor> {
  const repo = createRepository(handle.db).scoped({ workspaceId: "a" });
  // The share page is read without a session, as the cookie-less request below does.
  if (who === "guest") {
    return { kind: "guest", guestId: "", shareLinkId: linkId, workspaceId: "a", email: "", emailVerified: false, anonymous: true };
  }
  const userId = userIds[who as "pm" | "editor" | "client"];
  return (await loadActor(repo, { userId } as Parameters<typeof loadActor>[1]))!;
}

/** `sql` lists every candidate id in list order; `authorize` decides each. */
async function oracle(who: Who, kind: keyof typeof REF_KEY, sql: string, linkId = "link-project") {
  const repo = createRepository(handle.db).scoped({ workspaceId: "a" });
  const ids = await sqlIds(sql);
  const policy = await loadPolicyContext(repo, await actorOf(who, linkId), {
    [REF_KEY[kind]]: ids,
    ...(who === "guest" ? { shareLinkIds: [linkId] } : {}),
  } as PolicyRefs);
  return ids.filter((id) => authorize(policy, { kind, id } as ResourceRef, "view").allow);
}

const ordered = (table: string, where: string, column = "created_at", direction = "desc") =>
  `select id from ${table} where workspace_id = 'a' and ${where} order by ${column} ${direction}, id ${direction}`;

const DELIVERABLES_SQL = ordered("deliverables", "deleted_at is null", "updated_at");
const COMMENTS_SQL = ordered("comments", `version_id = '${VERSION}'`, "created_at", "asc");

/** Rows within microseconds of each other, several sharing one value. */
async function crowd(table: string, column: "updated_at" | "created_at") {
  await handle.pool.query(`
    update ${table} as t set ${column} = timestamptz '2026-05-01 10:00:00+00' + (r.n % 7) * interval '1 microsecond'
    from (select id, row_number() over (order by id) as n from ${table}) as r where r.id = t.id`);
}

let queries = 0;
let restoreCounter = () => {};
function installCounter() {
  const proto = (handle.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client
    .prototype;
  const original = proto.query;
  proto.query = function (this: unknown, ...args: unknown[]) {
    queries += 1;
    return original.apply(this, args);
  };
  restoreCounter = () => {
    proto.query = original;
  };
}

beforeAll(async () => {
  await startHarness();
  const { db } = handle;
  cookies.owner = ownerCookie;
  cookies.guest = "";
  for (const [who, role] of [
    ["pm", "project_manager"],
    ["editor", "editor"],
    ["client", "client_reviewer"],
  ] as const) {
    const email = `${who}@starship.test`;
    userIds[who] = (await inviteUser({ email, name: who, headers: HEADERS })).userId;
    await db.insert(workspaceMembers).values({
      id: `m-${who}`,
      workspaceId: "a",
      userId: userIds[who],
      role,
      clientId: who === "client" ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
  }

  await db.insert(clients).values([
    { id: "client-x", workspaceId: "a", name: "Other client" },
    ...range(12).map((n) => ({ id: `c${pad(n)}`, workspaceId: "a", name: `Client ${pad(n)}` })),
  ]);
  await db.insert(users).values(range(14).map((n) => ({ id: `u${pad(n)}`, name: `User ${pad(n)}`, email: `u${n}@x.test` })));
  await db.insert(workspaceMembers).values(
    range(14).map((n) => ({
      id: `m${pad(n)}`,
      workspaceId: "a",
      userId: `u${pad(n)}`,
      role: n % 3 === 0 ? ("client_reviewer" as const) : ("editor" as const),
      clientId: n % 3 === 0 ? "c00" : null,
    })),
  );
  await db.insert(invitations).values(
    range(15).map((n) => ({
      id: `inv${pad(n)}`,
      workspaceId: "a",
      email: `inv${n}@x.test`,
      role: "editor" as const,
      inviterId: userIds.pm,
      expiresAt: new Date(Date.now() + 86_400_000),
    })),
  );

  // p00: the client's. p01: internal. p02: another client's, not granted.
  await db.insert(projects).values([
    { id: P, workspaceId: "a", name: "Client project", clientId: "client-a" },
    { id: "p01", workspaceId: "a", name: "Internal project" },
    { id: "p02", workspaceId: "a", name: "Rival project", clientId: "client-x" },
  ]);
  await db.insert(clientProjectAccess).values({
    id: randomUUID(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: "m-client",
    projectId: P,
  });
  // p03: another client's, but the client user holds a grant on it. Its work is still not theirs.
  await db.insert(projects).values({ id: "p03", workspaceId: "a", name: "Granted rival project", clientId: "client-x" });
  await db.insert(clientProjectAccess).values({
    id: randomUUID(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: "m-client",
    projectId: "p03",
  });
  await db.insert(projectMemberAssignments).values(
    ["m00", "m01", "m02"].map((memberId) => ({ id: randomUUID(), workspaceId: "a", projectId: P, memberId })),
  );
  const [seeded] = await db.select({ statusId: tasks.statusId }).from(tasks).where(eq(tasks.id, "task-a"));
  await db
    .insert(tasks)
    .values({ id: "t-editor", workspaceId: "a", projectId: P, statusId: seeded!.statusId, title: "Cut", assigneeId: userIds.editor });

  // 30 deliverables of p00. n % 3: 0 the client sees it, 1 internal only, 2 trashed or deleted.
  await db.insert(deliverables).values(
    range(30).map((n) => ({
      id: `d${pad(n)}`,
      workspaceId: "a",
      projectId: P,
      name: n % 3 === 1 ? `${SECRET_NAME} ${n}` : `Cut ${pad(n)}`,
      taskId: n % 4 === 0 ? "t-editor" : null,
      folderName: n % 3 === 1 ? SECRET_FOLDER : n % 2 === 0 ? "Selects" : "Finals",
      deletedAt: n % 11 === 7 ? new Date() : null, purgeAfter: n % 11 === 7 ? new Date() : null,
    })),
  );
  await db.insert(versions).values(
    range(30).map((n) => ({
      id: `v${pad(n)}`,
      workspaceId: "a",
      deliverableId: `d${pad(n)}`,
      versionNumber: 1,
      uploadedBy: userIds.pm,
      originalKey: `secret-key-${pad(n)}`,
      sizeBytes: 1,
      isClientVisible: n % 3 !== 1,
      processingStatus: n % 3 === 2 && n % 2 === 0 ? ("trashed" as const) : ("ready" as const),
      deletedAt: n % 3 === 2 && n % 2 === 1 ? new Date() : null, purgeAfter: n % 3 === 2 && n % 2 === 1 ? new Date() : null,
    })),
  );
  // Shared work the client has no grant for.
  await db.insert(deliverables).values(
    ["p01", "p02", "p03"].map((projectId) => ({ id: `d-${projectId}`, workspaceId: "a", projectId, name: `${SECRET_NAME} ${projectId}` })),
  );
  await db.insert(versions).values(
    ["p01", "p02", "p03"].map((projectId) => ({
      id: `v-${projectId}`,
      workspaceId: "a",
      deliverableId: `d-${projectId}`,
      versionNumber: 1,
      uploadedBy: userIds.pm,
      originalKey: "secret-key-other",
      sizeBytes: 1,
      isClientVisible: true,
      processingStatus: "ready" as const,
    })),
  );

  await db.insert(projectFiles).values(
    range(20).map((n) => ({
      id: randomUUID(),
      workspaceId: "a",
      projectId: n % 5 === 4 ? "p01" : P,
      name: `file-${n}.pdf`,
      kind: "doc" as const,
      mimeType: "application/pdf",
      sizeBytes: 0,
      objectKey: `workspaces/a/uploads/${randomUUID()}/original`,
      uploadedBy: userIds.pm,
      deletedAt: n % 7 === 3 ? new Date() : null,
      purgeAfter: n % 7 === 3 ? new Date() : null,
    })),
  );

  const link = (id: string, token: string, projectId: string, folderName: string | null) => ({
    id,
    workspaceId: "a",
    tokenHash: createHash("sha256").update(token).digest("hex"),
    scopeType: folderName === null ? ("project" as const) : ("folder" as const),
    mode: "review" as const,
    projectId,
    folderName,
    canComment: true,
  });
  await db.insert(shareLinks).values([
    link("link-project", "share-project", P, null),
    link("link-folder", "share-folder", P, "Selects"),
    ...range(12).map((n) => link(`link${pad(n)}`, `token-${pad(n)}`, n % 4 === 3 ? "p01" : P, null)),
  ]);

  await db.insert(workspaceInvoices).values(
    range(25).map((n) => ({
      id: `inv-${pad(n)}`,
      workspaceId: "a",
      amountCents: 100 + n,
      // Only one invoice may be open at a time per purpose.
      status: "paid" as const,
      dueAt: new Date(),
    })),
  );
  await db.insert(editorLedgerEntries).values(
    range(30).map((n) => ({
      id: `led${pad(n)}`,
      workspaceId: "a",
      editorUserId: n % 3 === 0 ? userIds.editor : userIds.pm,
      entryType: "tip" as const,
      amountCents: 100,
      note: "tip",
      // Append-only, so the shared instants are set on insert.
      createdAt: new Date(Date.UTC(2026, 4, 1, 10, 0, 0, n % 7)),
    })),
  );
  await db.insert(payoutRequests).values(
    range(24).map((n) => ({
      id: `req${pad(n)}`,
      workspaceId: "a",
      editorUserId: n % 3 === 0 ? userIds.editor : userIds.pm,
      amountCents: 100,
      payoutMethod: "wise",
      payoutDetails: "account",
      // Only one request may be open per editor.
      status: "rejected" as const,
    })),
  );

  // 40 comments on v00: some internal, some deleted, some replies, some general.
  const comment = (n: number) => ({
    id: `cm${pad(n)}`,
    workspaceId: "a",
    versionId: VERSION,
    authorUserId: userIds.pm,
    body: { type: "doc" },
    plainText: n % 3 === 1 ? `${SECRET_NAME} note ${n}` : `note ${n}`,
    audience: n % 3 === 1 ? ("internal" as const) : ("client" as const),
    frame: n % 5 === 0 ? null : 40 - n,
    deletedAt: n % 13 === 5 ? new Date() : null,
  });
  await db.insert(comments).values(range(30).map(comment));
  // Replies to the first comment (client) come last, on other pages than it.
  await db.insert(comments).values(range(10).map((n) => ({ ...comment(30 + n), parentId: "cm00", audience: "client" as const, plainText: "reply", deletedAt: null })));

  await crowd("workspace_members", "created_at");
  await crowd("invitations", "created_at");
  await crowd("clients", "created_at");
  await crowd("project_files", "created_at");
  await crowd("share_links", "created_at");
  await crowd("workspace_invoices", "created_at");
  await crowd("payout_requests", "created_at");
  await crowd("deliverables", "updated_at");
  await crowd("comments", "created_at");
  await handle.pool.query("update comments set created_at = timestamptz '2026-04-01 10:00:00+00' where id = 'cm00'");
  // The first deliverable listed is one everybody sees, so one row costs what many do.
  await handle.pool.query("update deliverables set updated_at = timestamptz '2026-05-02 10:00:00+00' where id = 'd00'");
  // Newest of all, so a page that picks it up and then drops it comes back short.
  await handle.pool.query("update deliverables set updated_at = timestamptz '2026-05-03 10:00:00+00' where id = 'd-p03'");
  installCounter();
  await analyzeTestDatabase();
}, 120_000);
afterAll(async () => {
  restoreCounter();
  await stopHarness();
});

async function same(who: Who, list: List, expected: string[], atLeast: number) {
  expect(expected.length, "the fixture is too small to page").toBeGreaterThanOrEqual(atLeast);
  for (const limit of [1, 4]) expect((await walk(who, list, limit)).ids).toEqual(expected);
}

describe("team lists: the union of all pages is the whole list", () => {
  it.each(["owner", "pm"] as const)("%s", async (who) => {
    await same(who, MEMBERS, await sqlIds(ordered("workspace_members", "true", "created_at", "asc")), 10);
    await same(who, INVITATIONS, await sqlIds(ordered("invitations", "true")), 10);
    await same(who, CLIENTS, await sqlIds(ordered("clients", "true")), 10);
    await same(who, LINKS, await sqlIds(ordered("share_links", `project_id = '${P}'`)), 10);
    await same(who, { path: "/share-links", key: "shareLinks" }, await sqlIds(ordered("share_links", "true")), 12);
  }, 60_000);

  it.each(["pm", "editor"] as const)("project members, %s", async (who) => {
    await same(who, PROJECT_MEMBERS, await sqlIds(ordered("workspace_members", "true", "created_at", "asc")), 10);
  }, 60_000);

  it("project files, pm", async () => {
    await same("pm", FILES, await sqlIds(ordered("project_files", `project_id = '${P}' and deleted_at is null`)), 10);
  });

  it("invoices, owner", async () => {
    await same("owner", INVOICES, await sqlIds(ordered("workspace_invoices", "true")), 20);
  }, 60_000);

  it.each(["pm", "editor"] as const)("payout lists, %s", async (who) => {
    const mine = who === "editor" ? `editor_user_id = '${userIds.editor}'` : "true";
    await same(who, LEDGER, await sqlIds(ordered("editor_ledger_entries", mine)), 8);
    await same(who, REQUESTS, await oracle(who, "payout_request", ordered("payout_requests", "true")), 8);
  }, 60_000);

  it("each row keeps what came with it", async () => {
    const members = (await walk("pm", MEMBERS, 3)).rows;
    expect([...(members.find((row) => row.id === "m-client")!.projectIds as string[])].sort()).toEqual([P, "p03"]);
    const assigned = (await walk("pm", PROJECT_MEMBERS, 3)).rows.filter((row) => row.isAssignedToProject);
    expect(assigned.map((row) => row.id).sort()).toEqual(["m00", "m01", "m02"]);
    const clientRows = (await walk("pm", CLIENTS, 3)).rows;
    expect(clientRows.find((row) => row.id === "c00")!.contactCount).toBe(5);
  });

  it.each([
    ["editor", MEMBERS, 403],
    ["client", MEMBERS, 403],
    ["guest", MEMBERS, 401],
    ["editor", INVITATIONS, 403],
    ["client", CLIENTS, 403],
    ["editor", LINKS, 403],
    ["client", PROJECT_MEMBERS, 403],
    ["editor", FILES, 403],
    ["client", FILES, 403],
    ["guest", FILES, 401],
    ["pm", INVOICES, 403],
    ["client", LEDGER, 403],
    ["guest", COMMENTS, 401],
    ["guest", PORTAL, 401],
  ] as const)("%s is refused %o", async (who, list, status) => {
    expect((await get(who, list.path)).statusCode).toBe(status);
  });
});

describe("portal: the union of all pages is what the client may see", () => {
  it("client", async () => {
    const expected = await oracle("client", "deliverable", DELIVERABLES_SQL);
    await same("client", PORTAL, expected, 8);
  }, 60_000);

  it("never lists a video of another client's project, grant or not, and leaves no hole for it", async () => {
    const { bodies, ids } = await walk("client", PORTAL, 1);
    expect(ids).not.toContain("d-p03");
    for (const body of bodies) {
      expect(body).not.toContain("d-p03");
      expect(body).not.toContain("Granted rival project");
      expect((JSON.parse(body) as { deliverables: Row[] }).deliverables).toHaveLength(1);
    }
  });

  it("never names hidden work, and lists the granted projects whole on every page", async () => {
    const { bodies } = await walk("client", PORTAL, 2);
    for (const body of bodies) {
      expect(body).not.toContain(SECRET_NAME);
      expect(body).not.toContain(SECRET_FOLDER);
      expect(body).not.toContain("secret-key");
      expect(body).not.toContain("Rival project");
      expect((JSON.parse(body) as { projects: Row[] }).projects.map((row) => row.id)).toEqual([P]);
    }
  });

  it("a page carries the versions of its own videos only", async () => {
    const body = (await get("client", "/portal?limit=2")).json() as { deliverables: Row[]; versions: { deliverableId: string }[] };
    expect(body.versions.map((row) => row.deliverableId).sort()).toEqual(body.deliverables.map((row) => row.id).sort());
  });

  it("staff get an empty portal with no next page", async () => {
    expect((await get("pm", "/portal")).json()).toMatchObject({ deliverables: [], nextCursor: null });
  });
});

describe("share page: the union of all pages is what the guest may see", () => {
  it.each([
    [SHARE, "link-project", 8],
    [SHARE_FOLDER, "link-folder", 4],
  ] as const)("%o", async (list, linkId, atLeast) => {
    const expected = await oracle("guest", "deliverable", DELIVERABLES_SQL, linkId);
    await same("guest", list, expected, atLeast);
    const { bodies } = await walk("guest", list, 2);
    expect(bodies.join("")).not.toContain(SECRET_NAME);
    expect(bodies.join("")).not.toContain("secret-key");
  }, 60_000);
});

describe("version comments", () => {
  it.each(["pm", "editor", "client"] as const)("the union of all pages is what %s may see", async (who) => {
    const all = await oracle(who, "comment", COMMENTS_SQL);
    // Staff are not shown deleted comments; a client gets them as empty tombstones.
    const deleted = new Set(await sqlIds("select id from comments where deleted_at is not null"));
    const expected = who === "client" ? all : all.filter((id) => !deleted.has(id));
    await same(who, COMMENTS, expected, 20);
  }, 90_000);

  it("a client gets no internal note, no body of a deleted one, and counts replies on later pages", async () => {
    const { rows, bodies } = await walk("client", COMMENTS, 4);
    expect(bodies.join("")).not.toContain(SECRET_NAME);
    expect(rows.filter((row) => row.deleted).map((row) => row.plainText)).toEqual([null, null]);
    expect(rows[0]).toMatchObject({ id: "cm00", replyCount: 10 });
  });

  it("staff rows have the shape the version page used", async () => {
    const [first] = (await page("pm", COMMENTS, 1)).rows;
    expect(first).toMatchObject({
      id: "cm00",
      frameNumber: null,
      visibility: "client",
      body: "note 0",
      authorDisplayName: "pm",
      _perm: { actions: expect.any(Array) },
    });
  });

  it("defaults to 200 rows and takes no more", async () => {
    await handle.db.insert(comments).values(
      range(201).map((n) => ({
        id: `big${n}`,
        workspaceId: "a",
        versionId: "v03",
        authorUserId: userIds.pm,
        body: { type: "doc" },
        plainText: "note",
        audience: "client" as const,
      })),
    );
    for (const who of ["pm", "client"] as const) {
      const body = (await get(who, "/videos/versions/v03/comments")).json();
      expect([body.comments?.length, typeof body.nextCursor]).toEqual([200, "string"]);
      expect((await get(who, "/videos/versions/v03/comments?limit=201")).statusCode).toBe(400);
    }
  });

  it("a version the caller cannot see is 404", async () => {
    expect((await get("client", "/videos/versions/v01/comments")).statusCode).toBe(404);
    expect((await get("editor", "/videos/versions/v01/comments")).statusCode).toBe(404);
  });

  it.each(["pm", "client"] as const)("is no longer part of the version page, %s", async (who) => {
    const response = await get(who, `/videos/versions/${VERSION}`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).not.toHaveProperty("comments");
  });
});

const PAGED: readonly (readonly [Who, List])[] = [
  ["pm", MEMBERS],
  ["pm", INVITATIONS],
  ["pm", CLIENTS],
  ["pm", PROJECT_MEMBERS],
  ["pm", FILES],
  ["pm", LINKS],
  ["owner", INVOICES],
  ["pm", LEDGER],
  ["pm", REQUESTS],
  ["client", PORTAL],
  ["guest", SHARE],
  ["pm", COMMENTS],
];

describe("parameters", () => {
  it.each(PAGED)("%s %o: a bad cursor is 400 INVALID_CURSOR, and so is another list's", async (who, list) => {
    const other = await page("pm", list === MEMBERS ? CLIENTS : MEMBERS, 1);
    for (const cursor of ["nonsense", other.next!]) {
      const response = await get(who, withQuery(list.path, { [list.cursor ?? "cursor"]: cursor }));
      expect([cursor, response.statusCode, response.json().code]).toEqual([cursor, 400, "INVALID_CURSOR"]);
    }
  });

  it.each(PAGED.filter(([, list]) => list !== COMMENTS))("%s %o: limit is 1 to 100", async (who, list) => {
    for (const limit of [0, 101]) {
      const response = await get(who, withQuery(list.path, { limit }));
      expect([response.statusCode, response.json().code]).toEqual([400, "VALIDATION_ERROR"]);
    }
  });

  it.each([
    ["pm", LINKS, "/share-links?projectId=p01"],
    ["pm", FILES, "/projects/p01/files"],
    ["pm", COMMENTS, "/videos/versions/v03/comments"],
    ["guest", SHARE, "/share/share-folder"],
    ["pm", PROJECT_MEMBERS, "/projects/p01/members"],
  ] as const)("%s: a cursor of %o is refused by %s", async (who, list, other) => {
    const { next } = await page(who, list, 1);
    const response = await get(who, withQuery(other, { cursor: next! }));
    expect([response.statusCode, response.json().code]).toEqual([400, "INVALID_CURSOR"]);
  });

  it("the payout cursors do not fit each other, and one editor's not another's", async () => {
    const ledger = (await page("pm", LEDGER, 1)).next!;
    for (const path of [
      withQuery("/payouts/summary", { requestsCursor: ledger }),
      withQuery("/payouts/summary", { ledgerCursor: ledger, editorUserId: userIds.editor }),
    ]) {
      const response = await get("pm", path);
      expect([response.statusCode, response.json().code]).toEqual([400, "INVALID_CURSOR"]);
    }
  });
});

describe("query count", () => {
  // Added here so that the walks above stay small: enough of every list for a page of 50.
  beforeAll(async () => {
    const { db } = handle;
    const many = range(60);
    const uid = (n: number) => `qu${pad(n)}`;
    await db.insert(clients).values(many.map((n) => ({ id: `qc${pad(n)}`, workspaceId: "a", name: `Q client ${n}` })));
    await db.insert(users).values(many.map((n) => ({ id: uid(n), name: `Q user ${n}`, email: `q${n}@x.test` })));
    await db
      .insert(workspaceMembers)
      .values(many.map((n) => ({ id: `qm${pad(n)}`, workspaceId: "a", userId: uid(n), role: "editor" as const })));
    await db
      .insert(projectMemberAssignments)
      .values(many.map((n) => ({ id: randomUUID(), workspaceId: "a", projectId: P, memberId: `qm${pad(n)}` })));
    await db.insert(invitations).values(
      many.map((n) => ({
        id: `qi${pad(n)}`,
        workspaceId: "a",
        email: `qi${n}@x.test`,
        role: "editor" as const,
        inviterId: userIds.pm,
        expiresAt: new Date(Date.now() + 86_400_000),
      })),
    );
    await db
      .insert(deliverables)
      .values(many.map((n) => ({ id: `qd${pad(n)}`, workspaceId: "a", projectId: P, name: `Q cut ${n}` })));
    await db.insert(versions).values(
      many.map((n) => ({
        id: `qv${pad(n)}`,
        workspaceId: "a",
        deliverableId: `qd${pad(n)}`,
        versionNumber: 1,
        uploadedBy: userIds.pm,
        originalKey: `q-key-${n}`,
        sizeBytes: 1,
        isClientVisible: true,
        processingStatus: "ready" as const,
      })),
    );
    await db.insert(projectFiles).values(
      many.map((n) => ({
        id: randomUUID(),
        workspaceId: "a",
        projectId: P,
        name: `q-${n}.pdf`,
        kind: "doc" as const,
        mimeType: "application/pdf",
        sizeBytes: 0,
        objectKey: `workspaces/a/uploads/${randomUUID()}/original`,
        uploadedBy: userIds.pm,
      })),
    );
    await db.insert(shareLinks).values(
      many.map((n) => ({
        id: `ql${pad(n)}`,
        workspaceId: "a",
        tokenHash: createHash("sha256").update(`q-token-${n}`).digest("hex"),
        scopeType: "project" as const,
        mode: "review" as const,
        projectId: P,
        canComment: true,
      })),
    );
    await db.insert(workspaceInvoices).values(
      many.map((n) => ({ id: `qn${pad(n)}`, workspaceId: "a", amountCents: 1, status: "paid" as const, dueAt: new Date() })),
    );
    await db.insert(editorLedgerEntries).values(
      many.map((n) => ({
        id: `qe${pad(n)}`,
        workspaceId: "a",
        editorUserId: uid(n),
        entryType: "tip" as const,
        amountCents: 1,
        note: "tip",
      })),
    );
    await db.insert(payoutRequests).values(
      many.map((n) => ({
        id: `qr${pad(n)}`,
        workspaceId: "a",
        editorUserId: uid(n),
        amountCents: 1,
        payoutMethod: "wise",
        payoutDetails: "account",
        status: "rejected" as const,
      })),
    );
    await db.insert(comments).values(
      many.map((n) => ({
        id: `qk${pad(n)}`,
        workspaceId: "a",
        versionId: VERSION,
        authorUserId: userIds.pm,
        body: { type: "doc" },
        plainText: "q",
        audience: "client" as const,
      })),
    );
  }, 60_000);

  async function cost(who: Who, list: List, limit: number) {
    // Every opening from outside is one to write down (at most every 15 seconds): both sides pay for it.
    await handle.db.update(versions).set({ externalOpenedAt: null });
    const before = queries;
    const got = await page(who, list, limit);
    expect(got.rows).toHaveLength(limit);
    return queries - before;
  }

  it.each([
    ["pm", MEMBERS],
    ["pm", INVITATIONS],
    ["pm", CLIENTS],
    ["pm", PROJECT_MEMBERS],
    ["pm", FILES],
    ["pm", LINKS],
    ["owner", INVOICES],
    ["pm", LEDGER],
    ["pm", REQUESTS],
    ["client", PORTAL],
    ["guest", SHARE],
    ["pm", COMMENTS],
    ["client", COMMENTS],
  ] as const)("%s %o costs the same for 1 row and 50", async (who, list) => {
    const one = await cost(who, list, 1);
    expect(one).toBeGreaterThan(0);
    expect(await cost(who, list, 50)).toBe(one);
  });
});

it("a soft-deleted video leaves the share page, and an empty link has no next page", async () => {
  await handle.db.update(deliverables).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(deliverables.projectId, P));
  expect((await get("guest", "/share/share-project")).json()).toMatchObject({ deliverables: [], nextCursor: null });
});
