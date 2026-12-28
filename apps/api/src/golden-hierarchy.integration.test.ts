/**
 * Golden test of the P1-A endpoints (MASTER §2, "Frozen contracts"): both trees,
 * the Edited list and planning a video, byte for byte as `main` gave them. The
 * older contracts are in `golden-contracts`, which has the same rules: the JSON is
 * recorded by this file on `main` at the commit it names and never edited; a
 * change a plan allows is written in `ALLOWED`. To record: copy this file into a
 * checkout of `main` and run it there with GOLDEN_RECORD=<commit>.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import {
  accounts, clientProjectAccess, clients, deliverables, eq, projectContainers, projectFiles, projectMemberAssignments, projects,
  rawAssignments, rawFolders, tasks, users, versions, workflowStatuses, workspaceMembers, workspaces,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, app, handle, ownerPool, PASSWORD, startHarnessWith, stopHarness } from "../test/fixtures.js";

const FILE = new URL("../test/golden/hierarchy.json", import.meta.url);
const commit = process.env.GOLDEN_RECORD;
type Answers = Record<string, string>;
type Recorded = { commit: string; reads: Answers; writes: Answers };
const golden: Omit<Recorded, "commit"> = commit ? { reads: {}, writes: {} } : (JSON.parse(readFileSync(FILE, "utf8")) as Recorded);

const PEOPLE = { owner: "agency_owner", pm: "project_manager", editor: "editor", tasked: "editor", client: "client_reviewer" } as const;
type Who = keyof typeof PEOPLE;
const WHO = Object.keys(PEOPLE) as Who[];
const cookies = {} as Record<Who, string>;
const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-h" };
const KINDS = ["user", "member", "client", "container", "project", "status", "task", "video", "version", "folder", "file", "row"] as const;
const id = (kind: (typeof KINDS)[number], n: number) =>
  `00000000-0000-4000-9${String(KINDS.indexOf(kind)).padStart(3, "0")}-${String(n).padStart(12, "0")}`;
const user = (who: Who) => id("user", WHO.indexOf(who));
const member = (who: Who) => id("member", WHO.indexOf(who));
const range = (count: number) => Array.from({ length: count }, (_, n) => n);
const W = "h";
const VIDEOS = 14;

async function seed() {
  const { db } = handle;
  const [hash] = await db.select({ password: accounts.password }).from(accounts).limit(1);
  await db.insert(workspaces).values({ id: W, name: "Golden trees", slug: "studio-h" });
  await db.insert(users).values(WHO.map((who) => ({ id: user(who), name: `Person ${who}`, email: `${who}@trees.test`, emailVerified: true })));
  await db.insert(accounts).values(WHO.map((who) => ({ id: `account-${who}`, accountId: user(who), providerId: "credential", userId: user(who), password: hash!.password })));
  await db.insert(clients).values(range(2).map((n) => ({ id: id("client", n), workspaceId: W, name: `Client ${n}` })));
  await db.insert(workspaceMembers).values(
    WHO.map((who) => ({ id: member(who), workspaceId: W, userId: user(who), role: PEOPLE[who], clientId: who === "client" ? id("client", 0) : null })),
  );
  // Client 0: two folders, one of them with a folder below it. One more for no client.
  await db.insert(projectContainers).values([
    { id: id("container", 0), workspaceId: W, clientId: id("client", 0), depth: 1, name: "Campaigns" },
    { id: id("container", 1), workspaceId: W, clientId: id("client", 0), depth: 1, name: "Films" },
    { id: id("container", 3), workspaceId: W, clientId: null, depth: 1, name: "Internal" },
  ]);
  await db.insert(projectContainers).values({ id: id("container", 2), workspaceId: W, clientId: id("client", 0), parentId: id("container", 0), depth: 2, name: "Spring" });
  await db.insert(projects).values(
    range(9).map((n) => ({
      id: id("project", n), workspaceId: W, name: `Film ${n}`, createdById: user("pm"), clientId: n < 7 ? id("client", 0) : n === 7 ? id("client", 1) : null,
      containerId: n < 5 ? id("container", 2) : n === 5 ? id("container", 1) : n === 8 ? id("container", 3) : null,
    })),
  );
  await db.insert(projectMemberAssignments).values([0, 1, 5, 7].map((n) => ({ id: id("row", n), workspaceId: W, projectId: id("project", n), memberId: member("editor") })));
  await db.insert(clientProjectAccess).values([0, 1].map((n) => ({ id: id("row", n), workspaceId: W, clientId: id("client", 0), memberId: member("client"), projectId: id("project", n) })));
  const categories = ["backlog", "in_progress", "in_review", "changes_requested", "approved", "delivered"] as const;
  await db.insert(workflowStatuses).values(categories.map((systemCategory, n) => ({ id: id("status", n), workspaceId: W, label: `Our ${systemCategory}`, systemCategory, position: n, isDefault: n === 0 })));
  await db.insert(tasks).values(
    range(5).map((n) => ({
      id: id("task", n), workspaceId: W, projectId: id("project", 0), statusId: id("status", n), title: `Cut ${n}`, description: n % 2 ? "Long words ".repeat(30) : null, createdById: user("pm"),
      assigneeId: [user("editor"), user("tasked"), null][n % 3], dueAt: n % 2 ? new Date("2026-06-01T10:00:00Z") : null, position: `a${n}`,
    })),
  );
  const states = ["draft", "in_review", "changes_requested", "internal_approved", "approved"] as const;
  // Those with a task, those without one in every review state, two planned ones and an archived one.
  await db.insert(deliverables).values(
    range(VIDEOS).map((n) => ({
      id: id("video", n), workspaceId: W, projectId: id("project", n === 13 ? 1 : 0), taskId: n < 5 ? id("task", n) : null, name: `Cut film ${n}`, folderName: n % 3 ? "Reels" : null,
      createdById: user("editor"), status: states[n % 5], isArchived: n === 12, deliveredAt: n === 9 ? new Date("2026-05-20T00:00:00Z") : null,
    })),
  );
  await db.insert(versions).values(
    range(VIDEOS).filter((n) => n !== 0 && n !== 10).map((n) => ({
      id: id("version", n), workspaceId: W, deliverableId: id("video", n), versionNumber: 1, originalKey: `workspaces/h/uploads/${id("version", n)}/original`, originalFileName: `cut-${n}.mp4`,
      posterKey: `workspaces/h/derived/${id("version", n)}/p1/poster.jpg`, sizeBytes: 1000 + n, fpsNum: 24, fpsDen: 1, durationFrames: 240 + n, processingStatus: "ready" as const,
      reviewStatus: states[n % 5], isClientVisible: n % 2 === 1, uploadedBy: user("editor"),
    })),
  );
  for (const n of range(VIDEOS).filter((n) => n !== 0 && n !== 10)) await db.update(deliverables).set({ currentVersionId: id("version", n) }).where(eq(deliverables.id, id("video", n)));

  await db.insert(rawFolders).values(["Audio", "Camera", "Drone"].map((name, n) => ({ id: id("folder", n), workspaceId: W, projectId: id("project", 0), depth: 1, name, createdById: user(n ? "pm" : "editor") })));
  await db.insert(rawFolders).values({ id: id("folder", 3), workspaceId: W, projectId: id("project", 0), parentId: id("folder", 1), depth: 2, name: "Card A", createdById: user("pm") });
  await db.insert(projectFiles).values(
    range(8).map((n) => ({
      id: id("file", n), workspaceId: W, projectId: id("project", 0), rawFolderId: [null, id("folder", 1), id("folder", 3)][n % 3], taskId: n === 4 ? id("task", 1) : null, name: `clip-${n}.mov`,
      kind: n % 2 ? ("raw" as const) : ("reference" as const), mimeType: "video/quicktime", sizeBytes: 10 + n, objectKey: `workspaces/h/uploads/${id("file", n)}/original`, uploadedBy: user("editor"),
    })),
  );
  await db.insert(rawAssignments).values([
    { id: id("row", 0), workspaceId: W, projectId: id("project", 0), rawFolderId: id("folder", 1), memberId: member("tasked") },
    { id: id("row", 1), workspaceId: W, projectId: id("project", 0), rawFolderId: id("folder", 1), memberId: member("editor") },
    { id: id("row", 2), workspaceId: W, projectId: id("project", 0), projectFileId: id("file", 0), memberId: member("editor") },
  ]);

  // Fixed times, two rows to each microsecond, so that pages end inside a tie.
  for (const table of ["project_containers", "projects", "tasks", "deliverables", "versions", "raw_folders", "project_files"]) {
    await ownerPool().query(
      `UPDATE "${table}" x SET created_at = r.at, updated_at = r.at
         FROM (SELECT id, timestamptz '2026-05-01 10:00:00+00' + (row_number() OVER (ORDER BY id) / 2) * interval '1 microsecond' AS at FROM "${table}" WHERE workspace_id = 'h') r
        WHERE r.id = x.id`,
    );
  }
}

beforeAll(async () => {
  await startHarnessWith(undefined, createFakeStorage(), undefined, { rateLimitMax: 100_000 });
  await seed();
  await analyzeTestDatabase();
  for (const who of WHO) {
    const response = await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: HEADERS, payload: { email: `${who}@trees.test`, password: PASSWORD } });
    expect(response.statusCode, response.body).toBe(200);
    cookies[who] = [response.headers["set-cookie"] ?? []].flat().map((entry) => entry.split(";")[0]).join("; ");
  }
}, 60_000);
afterAll(async () => {
  await stopHarness();
  if (!commit) return;
  const reads = Object.fromEntries(Object.entries(golden.reads).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(FILE, `${JSON.stringify({ commit, reads, writes: golden.writes } satisfies Recorded, null, 1)}\n`);
});

const call = (who: Who, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...HEADERS, cookie: cookies[who], ...(method === "POST" ? { "idempotency-key": randomUUID() } : {}) },
    ...(payload ? { payload } : {}),
  });

const P = `/projects/${id("project", 0)}`;
/** Read two rows at a time to the end, the next page asked for with the recorded cursor. */
const LISTS = [
  "/hierarchy/clients", `/hierarchy/nodes?clientId=${id("client", 0)}`, "/hierarchy/nodes?clientId=none", `/hierarchy/nodes?parentId=${id("container", 0)}`, `/hierarchy/nodes?parentId=${id("container", 2)}`,
  `/hierarchy/nodes?parentId=${id("container", 2)}&sort=name_asc`,
  `${P}/edited`, `${P}/edited?sort=name_asc`, `${P}/edited?status=approved`, `${P}/edited?assigneeId=me`, `${P}/edited?assigneeId=none`, `${P}/edited?group=Reels`,
  `${P}/raw`, `${P}/raw?folderId=${id("folder", 1)}`, `${P}/raw?owner=me`, `${P}/raw?owner=none`, `${P}/raw?search=clip&sort=name_asc`, `${P}/raw?kind=raw&folderId=${id("folder", 3)}`,
];
const SINGLES = [
  "/portal/hierarchy", `${P}/workspace`, `/projects/${id("project", 8)}/workspace`, `${P}/raw/assignees`, `${P}/raw/assignees?q=editor`,
  `${P}/raw/files/${id("file", 1)}/download`, `${P}/raw/files/${id("file", 1)}/playback`,
];

type Edited = { items: { deliverableId: string; status: object }[]; nextCursor: string | null };
const internallyApproved = [id("video", 3), id("video", 8)];
/**
 * The changes a brief names. P2-A: a video approved inside and not sent yet says so, and no longer
 * "In Review". P5-A: the header offers the canvas to whoever has a place on the project, never to
 * someone who is there through a task.
 */
const ALLOWED = (who: Who, url: string, recorded: string): string => {
  if (url.endsWith("/workspace") && who !== "tasked") return recorded.replace('"tabs":["normal"]', '"tabs":["normal","canvas"]');
  if (!url.startsWith(`${P}/edited`) || !recorded.startsWith("200 ")) return recorded;
  const body = JSON.parse(recorded.slice(4)) as Edited;
  const status = { source: "review", key: "ready_to_send", label: "Ready to send" };
  return `200 ${JSON.stringify({ ...body, items: body.items.map((item) => (internallyApproved.includes(item.deliverableId) ? { ...item, status } : item)) })}`;
};

async function read(who: Who, url: string): Promise<string> {
  const response = await call(who, "GET", url);
  const key = `${who} ${url}`;
  const answer = `${response.statusCode} ${response.body}`;
  if (commit) golden.reads[key] = answer;
  else {
    expect(Object.hasOwn(golden.reads, key), `recorded: ${key}`).toBe(true);
    expect(answer, key).toBe(ALLOWED(who, url, golden.reads[key]!));
  }
  return golden.reads[key]!;
}

describe("the frozen reads of P1-A", () => {
  it.each(LISTS)("%s, page by page with recorded cursors", async (url) => {
    const pages = await Promise.all(
      WHO.map(async (who) => {
        let [at, count]: [string | null, number] = [null, 0];
        do {
          const recorded = await read(who, `${url}${url.includes("?") ? "&" : "?"}limit=2${at === null ? "" : `&cursor=${encodeURIComponent(at)}`}`);
          count += 1;
          at = recorded.startsWith("200 {") ? ((JSON.parse(recorded.slice(4)) as { nextCursor?: string | null }).nextCursor ?? null) : null;
        } while (at !== null && count < 50);
        return count;
      }),
    );
    expect(Math.max(...pages), url).toBeGreaterThan(0);
  });

  it.each(SINGLES)("%s", async (url) => {
    for (const who of WHO) await read(who, url);
  });

  it("the edited list filtered by In Review: the recorded rows but those now ready to send", async () => {
    const all = async (page: (url: string) => Promise<string>) => {
      const items: Edited["items"] = [];
      let cursor: string | null = null;
      do {
        const answer = await page(`${P}/edited?status=in_review&limit=2${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
        if (!answer.startsWith("200 ")) return answer;
        const body = JSON.parse(answer.slice(4)) as Edited;
        items.push(...body.items);
        cursor = body.nextCursor;
      } while (cursor !== null);
      return items;
    };
    let dropped = 0;
    for (const who of WHO) {
      const recorded = await all(async (url) => golden.reads[`${who} ${url}`]!);
      const now = await all(async (url) => call(who, "GET", url).then((response) => `${response.statusCode} ${response.body}`));
      const kept = typeof recorded === "string" ? recorded : recorded.filter((item) => !internallyApproved.includes(item.deliverableId));
      dropped += recorded.length - kept.length;
      expect(JSON.stringify(now), who).toBe(JSON.stringify(kept));
    }
    expect(dropped).toBeGreaterThan(0);
  });

  it("were recorded with rows, cursors and refusals", () => {
    const entries = Object.entries(golden.reads);
    expect(entries.filter(([key]) => key.includes("cursor=")).length).toBeGreaterThan(20);
    for (const who of WHO) expect(entries.some(([key, answer]) => key.startsWith(`${who} `) && answer.startsWith("200 ")), who).toBe(true);
    expect(entries.filter(([key, answer]) => key.startsWith("client ") && answer.startsWith("40")).length).toBeGreaterThan(5);
  });
});

describe("the frozen writes of P1-A", () => {
  const names = new Map<string, string>();
  const steady = (text: string) =>
    text
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (found) => {
        if (found.startsWith("00000000-")) return found;
        if (!names.has(found)) names.set(found, `<id ${names.size}>`);
        return names.get(found)!;
      })
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (found) => (Math.abs(Date.parse(found) - Date.now()) < 3 * 86_400_000 ? "<now>" : found));

  async function write(name: string, who: Who, method: "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) {
    const response = await call(who, method, url, payload);
    const answer = steady(`${response.statusCode} ${response.body}`);
    if (commit) golden.writes[name] = answer;
    else expect(answer, name).toBe(golden.writes[name]);
    return response;
  }
  const project = `/projects/${id("project", 1)}`;

  it("folders of projects: create, rename, move, place, delete", async () => {
    const created = (await write("container: create", "pm", "POST", "/hierarchy/containers", { clientId: id("client", 0), name: "New" })).json() as { container?: { id: string }; id?: string };
    const at = `/hierarchy/containers/${created.container?.id ?? created.id}`;
    await write("container: same name", "pm", "POST", "/hierarchy/containers", { clientId: id("client", 0), name: "new" });
    await write("container: refused", "editor", "POST", "/hierarchy/containers", { clientId: id("client", 0), name: "Mine" });
    await write("container: rename", "pm", "PATCH", at, { name: "Newer", expectedRowVersion: 0 });
    await write("container: stale", "pm", "PATCH", at, { name: "Newest", expectedRowVersion: 0 });
    await write("container: move", "pm", "POST", `${at}/move`, { parentId: id("container", 1), expectedRowVersion: 1 });
    await write("project: place", "pm", "PUT", `${project}/placement`, { containerId: id("container", 1), expectedContainerId: id("container", 2) });
    await write("project: place, moved meanwhile", "pm", "PUT", `${project}/placement`, { containerId: null, expectedContainerId: id("container", 2) });
    await write("container: delete", "pm", "DELETE", `${at}?expectedRowVersion=2`);
    await write("container: delete, not empty", "pm", "DELETE", `/hierarchy/containers/${id("container", 1)}?expectedRowVersion=0`);
  });

  it("raw footage: folders, files, assignments", async () => {
    const raw = `${P}/raw`;
    const created = (await write("raw folder: create", "editor", "POST", `${raw}/folders`, { name: "Sound" })).json() as { folder?: { id: string }; id?: string };
    const at = `${raw}/folders/${created.folder?.id ?? created.id}`;
    await write("raw folder: refused", "client", "POST", `${raw}/folders`, { name: "Mine" });
    await write("raw folder: rename", "editor", "PATCH", at, { name: "Sounds", expectedRowVersion: 0 });
    await write("raw folder: move", "pm", "POST", `${at}/move`, { parentId: id("folder", 2), expectedRowVersion: 1 });
    await write("raw folder: delete", "pm", "DELETE", `${at}?expectedRowVersion=2`);
    await write("raw file: rename", "editor", "PATCH", `${raw}/files/${id("file", 1)}`, { name: "take one.mov", expectedRowVersion: 0 });
    await write("raw file: move", "editor", "POST", `${raw}/files/move`, { files: [{ id: id("file", 1), expectedRowVersion: 1 }], folderId: null });
    await write("raw file: delete", "editor", "DELETE", `${raw}/files/${id("file", 1)}?expectedRowVersion=2`);
    await write("raw: assign", "pm", "PUT", `${raw}/assignments`, { targets: [{ kind: "folder", id: id("folder", 2) }, { kind: "file", id: id("file", 3) }], add: [member("editor")], remove: [] });
    await write("raw: assign, refused", "editor", "PUT", `${raw}/assignments`, { targets: [{ kind: "folder", id: id("folder", 2) }], add: [member("editor")] });
  });

  it("planning a video", async () => {
    await write("plan: full", "pm", "POST", `${P}/videos/plan`, { name: "Planned", description: "Wide", assigneeId: user("editor"), dueAt: "2026-07-01T10:00:00Z", group: "Reels" });
    await write("plan: name only", "editor", "POST", `${P}/videos/plan`, { name: "Planned too" });
    await write("plan: may not assign", "editor", "POST", `${P}/videos/plan`, { name: "No", assigneeId: user("editor") });
    await write("plan: by a client", "client", "POST", `${P}/videos/plan`, { name: "No" });
  });
});
