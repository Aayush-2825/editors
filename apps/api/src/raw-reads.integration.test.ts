/**
 * Tree B, reads (FOLDERS-V2-AND-HIERARCHY-PLAN §8, §9, §11, §14): an oracle over a
 * random tree for every role, the audience rules, and what the reads cost.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray, projectFileMedia, projectFiles, projects, rawAssignments, rawFolders, tasks } from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, handle, stopHarness } from "../test/fixtures.js";
import {
  as,
  assign,
  giveRaw,
  giveTask,
  grant,
  makeProject,
  makeRawFile,
  makeRawFolder,
  memberOf,
  startHierarchyHarnessWith,
  userIds,
  type Who,
} from "../test/hierarchy-harness.js";
import { queriesOf } from "../test/queries.js";

/** In every raw name, so that one that leaks is easy to spot. */
const MARK = "Zirconium";
const STAFF: Who[] = ["owner", "pm", "editor", "tasked", "writer"];
const OWNERS = ["pm", "editor", "tasked", "writer"] as const;

interface Item {
  id: string;
  name: string;
  /** The folder it is in. */
  parentId: string | null;
  owners: Set<Who>;
  kind?: string;
}
const folders = new Map<string, Item & { depth: number }>();
const files = new Map<string, Item>();
let projectId: string;

/** Mulberry32: the same tree every run. */
let seed = 20261222;
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;

beforeAll(async () => {
  await startHierarchyHarnessWith(createFakeStorage());
  projectId = await makeProject({ clientId: "client-a", name: "Film" });
  await assign("editor", projectId);
  await assign("writer", projectId);
  await giveTask("tasked", projectId);
  await grant(projectId);

  for (let n = 0; n < 45; n++) {
    const parent = random() < 0.85 ? pick([...folders.values()].filter((f) => f.depth < 8)) : undefined;
    const name = `${MARK} folder ${String(n).padStart(2, "0")}`;
    const { id, depth } = await makeRawFolder({ projectId, parent, name });
    folders.set(id, { id, name, parentId: parent?.id ?? null, depth, owners: new Set() });
  }
  for (let n = 0; n < 90; n++) {
    const parentId = random() < 0.9 ? pick([...folders.keys()]) : null;
    const kind = pick(["raw", "music"] as const);
    const name = `${MARK} clip ${String(n % 50).padStart(2, "0")}`;
    const id = await makeRawFile({ projectId, folderId: parentId, name, kind });
    files.set(id, { id, name, parentId, kind, owners: new Set() });
  }
  for (const [items, share] of [[folders, 0.22], [files, 0.12]] as const) {
    for (const item of items.values()) {
      if (random() > share) continue;
      for (const who of new Set([pick(OWNERS), pick(OWNERS)])) {
        await giveRaw(who, projectId, item.kind ? { file: item.id } : { folder: item.id });
        item.owners.add(who);
      }
    }
  }
  // What was deleted is nowhere, assigned or not.
  const gone = { deletedAt: new Date(), purgeAfter: new Date() };
  const folder = await makeRawFolder({ projectId, name: `${MARK} deleted folder` });
  const file = await makeRawFile({ projectId, folderId: folder.id, name: `${MARK} deleted clip` });
  await giveRaw("tasked", projectId, { folder: folder.id });
  await handle.db.update(rawFolders).set(gone).where(eq(rawFolders.id, folder.id));
  await handle.db.update(projectFiles).set(gone).where(eq(projectFiles.id, file));
  await analyzeTestDatabase();
}, 120_000);
afterAll(stopHarness);

/** Itself and every folder above it, nearest first. Shares nothing with the server. */
const chain = (item: Item): Item[] => [item, ...(item.parentId === null ? [] : chain(folders.get(item.parentId)!))];
const giver = (item: Item) => chain(item).find((at) => at.owners.size > 0);
const effective = (item: Item) => giver(item)?.owners ?? new Set<Who>();
const sees = (who: Who, item: Item) => who !== "tasked" || chain(item).some((at) => at.owners.has("tasked"));

type Row = {
  id: string;
  name: string;
  counts: object;
  owners: { memberId: string; name: string; role: string }[];
  othersCount: number;
  ownersFrom: object | null;
  _perm: { actions: string[]; rowVersion: number };
};
type Page = { path: { id: string; name: string }[]; folders: Row[]; files: Row[]; nextCursor: string | null };

const get = (who: Who, query: string, id = projectId) => as(who, "GET", `/projects/${id}/raw?${query}`);
/** Every page of one list. */
async function list(who: Who, query: string, limit = 7) {
  const pages: Page[] = [];
  let cursor = "";
  do {
    const response = await get(who, `${query}&limit=${limit}${cursor}`);
    expect(response.statusCode, response.body).toBe(200);
    pages.push(response.json());
    cursor = pages.at(-1)!.nextCursor ? `&cursor=${pages.at(-1)!.nextCursor}` : "";
  } while (cursor);
  for (const later of pages.slice(1)) expect(later.folders).toEqual([]);
  return { path: pages[0]!.path, folders: pages[0]!.folders, files: pages.flatMap((page) => page.files) };
}
const ids = (items: Iterable<{ id: string }>) => [...items].map((item) => item.id).sort();
/** Eight at a time; all are awaited. */
async function each<T>(items: readonly T[], work: (item: T) => Promise<void>) {
  const queue = [...items];
  while (queue.length > 0) await Promise.all(queue.splice(0, 8).map(work));
}
const PERSON = { owner: "agency_owner", pm: "project_manager", editor: "editor", tasked: "editor", writer: "scriptwriter", client: "" };
const byName = (a: Who, b: Who) => (a < b ? -1 : 1);

function expectRow(who: Who, row: Row, item: Item) {
  const owners = [...effective(item)].sort(byName);
  const named = who === "tasked" ? owners.filter((o) => o === "tasked") : owners;
  const from = giver(item);
  expect(row, row.name).toMatchObject({
    name: item.name,
    owners: named.map((o) => ({ memberId: memberOf(o), name: `Person ${o}`, role: PERSON[o] })),
    othersCount: owners.length - named.length,
    ownersFrom: from && from !== item && sees(who, from) ? { id: from.id, name: from.name } : null,
    rowVersion: 0,
  });
}

describe("oracle: every folder, every role", () => {
  it.each(STAFF)("%s", { timeout: 90_000 }, async (who) => {
    const seenFolders = [...folders.values()].filter((f) => sees(who, f));
    const seenFiles = [...files.values()].filter((f) => sees(who, f));
    if (who === "tasked") expect([seenFolders.length < folders.size, seenFiles.length > 5]).toEqual([true, true]);
    const seen = new Set([...seenFolders, ...seenFiles]);
    const isAt = (place: string | null) => (item: Item) =>
      seen.has(item) &&
      (place === null ? item.parentId === null || !sees(who, folders.get(item.parentId)!) : item.parentId === place);
    const isBelow = (place: string | null) => (item: Item) =>
      seen.has(item) && (place === null || chain(item).slice(1).some((at) => at.id === place));

    await each([null, ...folders.keys()], async (place) => {
      const here = place === null ? "" : `folderId=${place}`;
      if (place !== null && !sees(who, folders.get(place)!)) {
        expect((await get(who, here)).statusCode).toBe(404);
        return;
      }
      const plain = await list(who, here);
      expect(plain.path).toEqual(
        place === null ? [] : chain(folders.get(place)!).filter((f) => sees(who, f)).reverse().map(({ id, name }) => ({ id, name })),
      );
      expect(plain.folders.map((row) => row.name)).toEqual(seenFolders.filter(isAt(place)).map((f) => f.name).sort());
      expect(ids(plain.files)).toEqual(ids(seenFiles.filter(isAt(place))));
      for (const row of plain.folders) {
        expectRow(who, row, folders.get(row.id)!);
        expect(row.counts).toEqual({
          folders: seenFolders.filter(isBelow(row.id)).length,
          files: seenFiles.filter(isBelow(row.id)).length,
        });
      }
      for (const row of plain.files) expectRow(who, row, files.get(row.id)!);

      // Whose: the topmost matching items, at any depth below.
      const asked = who === "tasked" ? ["me"] : ["me", "none", memberOf("tasked"), memberOf("editor"), randomUUID()];
      for (const owner of asked) {
        const matches = (item: Item) => {
          const owners = effective(item);
          if (owner === "none") return owners.size === 0;
          return [...owners].some((o) => (owner === "me" ? o === who : memberOf(o) === owner));
        };
        const topmost = (item: Item) =>
          isBelow(place)(item) && matches(item) && !chain(item).slice(1).some((up) => isBelow(place)(up) && matches(up));
        const mine = await list(who, `${here}&owner=${owner}`);
        expect(ids(mine.folders), owner).toEqual(ids(seenFolders.filter(topmost)));
        expect(ids(mine.files), owner).toEqual(ids(seenFiles.filter(topmost)));
        const both = await list(who, `${here}&owner=${owner}&search=1`);
        expect(ids(both.folders)).toEqual(ids(seenFolders.filter((f) => isBelow(place)(f) && matches(f) && f.name.includes("1"))));
        expect(ids(both.files)).toEqual(ids(seenFiles.filter((f) => isBelow(place)(f) && matches(f) && f.name.includes("1"))));
      }
      const found = await list(who, `${here}&search=${MARK.toLowerCase()}%20clip%201&kind=music`);
      expect(found.folders).toEqual([]);
      expect(ids(found.files)).toEqual(
        ids(seenFiles.filter((f) => isBelow(place)(f) && f.kind === "music" && f.name.includes("clip 1"))),
      );
    });
  });
});

describe("a file by its id", () => {
  it.each([...STAFF, "client"] as Who[])("opens for %s exactly where the lists show it", async (who) => {
    const open = async (id: string) => (await as(who, "GET", `/projects/${projectId}/raw/files/${id}/download`)).statusCode;
    await each([...files.values()], async (item) => {
      expect(await open(item.id), item.name).toBe(who !== "client" && sees(who, item) ? 200 : 404);
    });
  });
});

describe("the list", () => {
  it("pages files by date or by name, once each, after the folders", async () => {
    const own = await makeProject({ clientId: null });
    const names = ["b.mov", "B.mov", "a.mov", "c.mov", "\u{1F600}.mov", "\uFF5A.mov"];
    for (const [n, name] of names.entries()) await makeRawFile({ projectId: own, name, createdAt: new Date(Date.UTC(2026, 0, 1 + (n % 3))) });
    const walk = async (sort: string) => {
      const found: string[] = [];
      let cursor = "";
      do {
        const page = (await get("pm", `sort=${sort}&limit=1${cursor}`, own)).json() as Page;
        found.push(...page.files.map((file) => file.name));
        cursor = page.nextCursor ? `&cursor=${page.nextCursor}` : "";
      } while (cursor);
      return found;
    };
    expect((await walk("name_asc")).map((name) => name.toLowerCase())).toEqual(["a.mov", "b.mov", "b.mov", "c.mov", "\uFF5A.mov", "\u{1F600}.mov"]);
    const byDate = await walk("created_desc");
    expect([...byDate].sort()).toEqual([...names].sort());
    expect(new Set(byDate.slice(0, 2))).toEqual(new Set(["a.mov", "\uFF5A.mov"]));
    const first = (await get("pm", "limit=1", own)).json() as Page;
    const crossed = await get("pm", `limit=1&sort=name_asc&cursor=${first.nextCursor}`, own);
    expect([crossed.statusCode, crossed.json()]).toMatchObject([400, { code: "INVALID_CURSOR" }]);
  });

  it("says what a file is, and shows a poster once there is one", async () => {
    const own = await makeProject({ clientId: null });
    const [ready, foreign] = [await makeRawFile({ projectId: own, name: "a" }), await makeRawFile({ projectId: own, name: "b" })];
    const taskId = randomUUID();
    await handle.db.insert(tasks).values({ id: taskId, workspaceId: "a", projectId: own, statusId: "status-a", title: "Cut" });
    await makeRawFile({ projectId: own, name: "c", taskId });
    await handle.db.insert(projectFileMedia).values([
      { projectFileId: ready, workspaceId: "a", status: "ready", posterKey: "workspaces/a/derived/poster.jpg", durationMs: 1200 },
      // A stored key is data: one that leaves the workspace is never signed.
      { projectFileId: foreign, workspaceId: "a", status: "ready", posterKey: "workspaces/b/derived/poster.jpg" },
    ]);
    const body = (await get("pm", "sort=name_asc", own)).json() as Page;
    expect(body.files).toMatchObject([
      {
        id: ready,
        kind: "raw",
        mimeType: "video/quicktime",
        sizeBytes: 7,
        isTaskFile: false,
        media: { status: "ready", posterUrl: expect.stringContaining("poster.jpg"), durationMs: 1200 },
      },
      { media: { status: "ready", posterUrl: null, durationMs: null } },
      { isTaskFile: true, media: { status: "none", posterUrl: null, durationMs: null } },
    ]);
    expect(Object.keys(body.files[0]!).sort()).toEqual(
      ["_perm", "createdAt", "id", "isTaskFile", "kind", "media", "mimeType", "name", "othersCount", "owners", "ownersFrom", "rowVersion", "sizeBytes"],
    );
    expect(body.files[0]!._perm).toEqual({ actions: ["view", "download", "update", "delete", "assign_raw"], rowVersion: 0 });
  });

  it("takes a name literally, and only a project the caller sees", async () => {
    expect(await list("pm", "search=%25")).toMatchObject({ folders: [], files: [] });
    const other = await makeProject({ clientId: null });
    await makeRawFolder({ projectId: other });
    expect((await get("editor", "", other)).statusCode).toBe(404);
    // A folder of another project is no place in this one.
    const [folder] = await handle.db.select().from(rawFolders).where(eq(rawFolders.projectId, other));
    expect((await get("pm", `folderId=${folder!.id}`)).statusCode).toBe(404);
    expect((await get("pm", `folderId=${folder!.id}`, other)).statusCode).toBe(200);
    expect((await get("pm", "kind=film")).statusCode).toBe(400);
  });
});

describe("someone with only a task", () => {
  it("may ask for their own and for nobody else's", async () => {
    for (const owner of ["none", memberOf("editor"), memberOf("tasked"), randomUUID()]) {
      const response = await get("tasked", `owner=${owner}`);
      expect([response.statusCode, response.json()], owner).toMatchObject([403, { code: "FORBIDDEN", reason: "role" }]);
    }
    expect((await get("tasked", "owner=me")).statusCode).toBe(200);
  });

  it("gets one answer for a hidden folder and an unknown one", async () => {
    const unknown = await get("tasked", `folderId=${randomUUID()}`);
    const hidden = [...folders.values()].filter((f) => !sees("tasked", f));
    expect(hidden.length).toBeGreaterThan(10);
    for (const { id } of hidden) expect((await get("tasked", `folderId=${id}`)).body).toBe(unknown.body);
  });

  it("meets no hidden name and no colleague, whatever they ask", async () => {
    const hidden = [...folders.values(), ...files.values()].filter((item) => !sees("tasked", item)).map((item) => `"${item.name}"`);
    // Two files may share a name: only names that nothing visible has.
    const known = new Set([...folders.values(), ...files.values()].filter((item) => sees("tasked", item)).map((item) => `"${item.name}"`));
    const secret = hidden.filter((name) => !known.has(name));
    expect(secret.length).toBeGreaterThan(20);
    const queries = ["", "owner=me", `search=${MARK}`, "kind=raw", ...[...folders.keys()].map((id) => `folderId=${id}`)];
    for (const query of queries) {
      const { body } = await get("tasked", `${query}&limit=100`);
      expect(secret.filter((name) => body.includes(name)), query).toEqual([]);
      expect(body.match(/Person (?!tasked)\w+/), query).toBeNull();
    }
  });

  it("gets nothing from a file of their own task", async () => {
    const own = await makeProject({ clientId: null });
    await giveTask("tasked", own);
    const [task] = await handle.db.select().from(tasks).where(eq(tasks.projectId, own));
    const file = await makeRawFile({ projectId: own, taskId: task!.id, by: "tasked" });
    expect((await get("tasked", "", own)).json()).toMatchObject({ folders: [], files: [], nextCursor: null });
    await giveRaw("tasked", own, { file });
    expect((await get("tasked", "", own)).json()).toMatchObject({ files: [{ id: file, _perm: { actions: ["view", "download"] } }] });
  });

  it("is offered the section only while something there is theirs", async () => {
    const own = await makeProject({ clientId: null });
    await giveTask("tasked", own);
    const folder = await makeRawFolder({ projectId: own });
    const file = await makeRawFile({ projectId: own, folderId: folder.id });
    const sections = async (who: Who) => ((await as(who, "GET", `/projects/${own}/workspace`)).json() as { sections: string[] }).sections;
    expect(await sections("tasked")).toEqual(["edited"]);
    await giveRaw("editor", own, { folder: folder.id });
    expect(await sections("tasked")).toEqual(["edited"]);
    await giveRaw("tasked", own, { file });
    expect(await sections("tasked")).toEqual(["edited", "raw"]);
    await handle.db.update(projectFiles).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(projectFiles.id, file));
    expect(await sections("tasked")).toEqual(["edited"]);
    await giveRaw("tasked", own, { folder: folder.id });
    expect(await sections("tasked")).toEqual(["edited", "raw"]);
    expect(await sections("pm")).toEqual(["edited", "raw", "script"]);
  });

  it("loses everything with the task, though the rows stay", async () => {
    const own = await makeProject({ clientId: null });
    await giveTask("tasked", own);
    const folder = await makeRawFolder({ projectId: own });
    await giveRaw("tasked", own, { folder: folder.id });
    expect((await get("tasked", `folderId=${folder.id}`, own)).statusCode).toBe(200);
    await handle.db.update(tasks).set({ assigneeId: null }).where(eq(tasks.projectId, own));
    expect((await get("tasked", `folderId=${folder.id}`, own)).statusCode).toBe(404);
    expect((await get("tasked", "", own)).statusCode).toBe(404);
    expect(await handle.db.select().from(rawAssignments).where(eq(rawAssignments.projectId, own))).toHaveLength(1);
  });
});

describe("clients", () => {
  it("are refused, and never meet a raw name, an owner or a number", async () => {
    // Even if a row ever named one.
    const [folder] = folders.keys();
    await giveRaw("client", projectId, { folder: folder! });
    const plain = await get("client", "");
    expect([plain.statusCode, plain.json()]).toMatchObject([403, { code: "FORBIDDEN" }]);
    // The same words for a project with raw footage, one without, and one that is not there.
    expect((await get("client", "", randomUUID())).body).toBe(plain.body);
    expect((await get("client", `folderId=${folder}`)).body).toBe(plain.body);
    const urls = [
      "/portal?limit=100",
      "/portal/hierarchy",
      "/projects?limit=100",
      `/projects/${projectId}`,
      `/projects/${projectId}/videos`,
      `/projects/${projectId}/files`,
      `/search?q=${MARK}`,
      "/notifications",
      "/current",
      "/tasks?limit=100",
      "/reviews",
    ];
    for (const url of urls) {
      const { body } = await as("client", "GET", url);
      expect(body.includes(MARK), url).toBe(false);
      expect(/"(raw\w*|ownersFrom|othersCount)"/.test(body), url).toBe(false);
    }
    await handle.db.delete(rawAssignments).where(eq(rawAssignments.memberId, memberOf("client")));
  });
});

describe("cost", () => {
  it("a project just filled to the limit still answers, before any statistics", async () => {
    const own = await makeProject({ clientId: null, name: "Full" });
    await giveTask("tasked", own);
    let level: string[] = [];
    // 10 + 90 + 900 + 1000 folders, four levels, then ten files in each.
    for (const [depth, n] of [[1, 10], [2, 90], [3, 900], [4, 1000]] as const) {
      const { rows } = await handle.pool.query<{ id: string }>(
        `insert into raw_folders (id, workspace_id, project_id, parent_id, depth, name)
         select gen_random_uuid()::text, 'a', $1, ($2::text[])[1 + n % greatest(cardinality($2::text[]), 1)], $3::int, 'n' || n from generate_series(1, $4::int) n returning id`,
        [own, level, depth, n],
      );
      level = rows.map((row) => row.id);
      await giveRaw("tasked", own, { folder: level[0]! });
    }
    await handle.pool.query(
      `insert into project_files (id, workspace_id, project_id, raw_folder_id, name, kind, mime_type, size_bytes, object_key, uploaded_by)
       select gen_random_uuid()::text, 'a', $1, f.id, 'clip ' || n, 'raw', 'video/mp4', 1, 'k', $2
         from raw_folders f, generate_series(1, 10) n where f.project_id = $1`,
      [own, userIds.pm],
    );
    for (const [who, query] of [["pm", ""], ["pm", "owner=none"], ["pm", "owner=me&search=clip"], ["tasked", "owner=me"], ["tasked", "search=clip"]] as const) {
      const started = performance.now();
      expect((await get(who, query, own)).statusCode).toBe(200);
      // A join that walks the tree for every file takes minutes; this takes a third of a second.
      expect(performance.now() - started, `${who} ${query}`).toBeLessThan(5000);
    }
    await handle.db.delete(projects).where(eq(projects.id, own));
  }, 60_000);

  it("a list costs the same for 1 row and for 50", async () => {
    const own = await makeProject({ clientId: null, name: "Cost" });
    await assign("editor", own);
    await giveTask("tasked", own);
    const top = await makeRawFolder({ projectId: own });
    await giveRaw("tasked", own, { folder: top.id });
    const add = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const child = await makeRawFolder({ projectId: own, parent: top });
        const file = await makeRawFile({ projectId: own, folderId: top.id });
        await makeRawFile({ projectId: own, folderId: child.id });
        await giveRaw("editor", own, { folder: child.id });
        await giveRaw("tasked", own, { file });
      }
    };
    await add(1);
    const cost = async () => {
      const result: Record<string, number> = {};
      for (const who of ["pm", "editor", "tasked"] as const)
        for (const query of ["", `folderId=${top.id}`, "owner=me"])
          result[`${who} ${query.replace(top.id, "…")}`] = await queriesOf(() => get(who, `${query}&limit=50`, own));
      return result;
    };
    const one = await cost();
    await add(49);
    const page = (await get("tasked", `folderId=${top.id}&limit=50`, own)).json() as Page;
    expect([page.folders.length, page.files.length]).toEqual([50, 50]);
    expect(await cost()).toEqual(one);
    for (const n of Object.values(one)) expect(n).toBeGreaterThan(3);
    console.log("queries", JSON.stringify(one));
    await handle.db.delete(projects).where(inArray(projects.id, [own]));
  }, 30_000);
});
