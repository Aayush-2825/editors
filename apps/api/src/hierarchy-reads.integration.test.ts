/**
 * Tree A, reads (FOLDERS-V2-AND-HIERARCHY-PLAN §14): an oracle over random trees
 * for every role, the leak checks, and what the reads cost.
 */
import { eq, projectContainers, projectMemberAssignments, projects, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, CONTAINER_A, handle, inviteUser, stopHarness } from "../test/fixtures.js";
import {
  addVideo,
  as,
  assign,
  giveTask,
  grant,
  makeClient,
  makeContainer,
  makeProject,
  startHierarchyHarness,
  WORK,
  type Who,
} from "../test/hierarchy-harness.js";

/** In every container name, so that one that leaks is easy to spot. */
const MARK = "Zirconium";
const STAFF: Who[] = ["owner", "pm", "editor", "tasked", "writer"];

interface Folder {
  id: string;
  name: string;
  clientId: string | null;
  parentId: string | null;
  depth: number;
}
interface Project {
  id: string;
  clientId: string | null;
  containerId: string | null;
  /** Videos that are neither deleted nor archived; and those a client may open. */
  videos: number;
  shared: number;
}
const folders = new Map<string, Folder>();
const all = new Map<string, Project>();
const assigned: Record<"editor" | "writer" | "tasked", Set<string>> = { editor: new Set(), writer: new Set(), tasked: new Set() };
const granted = new Set<string>();
let roots: (string | null)[] = [];

/** Mulberry32: the same trees every run. */
let seed = 20261222;
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;

beforeAll(async () => {
  await startHierarchyHarness();
  await handle.db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, "project-a"));
  all.set("project-a", { id: "project-a", clientId: "client-a", containerId: null, videos: 1, shared: 1 });
  roots = ["client-a", await makeClient("Beta client"), null, await makeClient("Client without projects")];

  folders.set(CONTAINER_A, { id: CONTAINER_A, name: "Aurora container", clientId: null, parentId: null, depth: 1 });

  // 200 containers over three roots, five levels.
  for (let n = 0; n < 200; n++) {
    const clientId = pick(roots.slice(0, 3));
    const parents = [...folders.values()].filter((f) => f.clientId === clientId && f.depth < 5);
    const parent = parents.length > 0 && random() < 0.85 ? pick(parents) : undefined;
    const name = `${MARK} ${n}`;
    const { id, depth } = await makeContainer({ clientId, parent, name });
    folders.set(id, { id, name, clientId, parentId: parent?.id ?? null, depth });
  }
  for (let n = 0; n < 130; n++) {
    const clientId = pick(roots.slice(0, 3));
    const inside = [...folders.values()].filter((f) => f.clientId === clientId);
    // A third of the filed projects share a few folders, so that levels have several pages.
    const containerId = random() < 0.85 ? pick(random() < 0.35 ? inside.slice(0, 3) : inside).id : null;
    const id = await makeProject({ clientId, containerId, name: `Film ${String(n % 40).padStart(2, "0")}` });
    const project: Project = { id, clientId, containerId, videos: 0, shared: 0 };
    all.set(id, project);
    for (let v = Math.floor(random() * 3); v > 0; v--) {
      const [work, archived] = [random() < 0.5 ? "shared" : pick(WORK), random() < 0.2];
      await addVideo(id, work, archived);
      if (work !== "deletedVideo" && !archived) project.videos++;
      if (work === "shared") project.shared++;
    }
    const part = random();
    if (part < 0.15) await assign("editor", id).then(() => assigned.editor.add(id));
    else if (part < 0.3) await giveTask("editor", id);
    if (random() < 0.08) await assign("writer", id).then(() => assigned.writer.add(id));
    if (random() < 0.2) await giveTask("tasked", id);
    if (random() < 0.7) await grant(id).then(() => granted.add(id));
  }
  await analyzeTestDatabase();
}, 120_000);
afterAll(stopHarness);

/** Recomputed here from raw rows, sharing nothing with the server. */
function expected(who: Who) {
  const manager = who === "owner" || who === "pm";
  const placed = [...all.values()].filter((p) => {
    if (manager) return true;
    if (who === "client") return granted.has(p.id) && p.clientId === "client-a" && p.shared > 0;
    return assigned[who as "editor"].has(p.id);
  });
  const above = (id: string | null): string[] => (id === null ? [] : [id, ...above(folders.get(id)!.parentId)]);
  const visible = new Set([...placed.flatMap((p) => above(p.containerId)), ...(manager ? folders.keys() : [])]);
  const counts = new Map([...visible].map((id) => [id, { containers: 0, projects: 0 }]));
  for (const id of visible) for (const up of above(folders.get(id)!.parentId)) counts.get(up)!.containers++;
  for (const p of placed) for (const up of above(p.containerId)) counts.get(up)!.projects++;
  return { placed, visible, counts };
}

type Node = { id: string; name: string; counts: { containers: number; projects: number; videos: number }; rowVersion: number };
type NodesPage = { path: { nodeType: string; id: string; name: string }[]; containers: Node[]; projects: Node[]; nextCursor: string | null };

/** Every page of one level. */
async function level(who: Who, query: string, sort = "updated_desc") {
  const pages: NodesPage[] = [];
  let cursor = "";
  do {
    const response = await as(who, "GET", `/hierarchy/nodes?${query}&sort=${sort}&limit=3${cursor}`);
    expect(response.statusCode, response.body).toBe(200);
    pages.push(response.json());
    cursor = pages.at(-1)!.nextCursor ? `&cursor=${pages.at(-1)!.nextCursor}` : "";
  } while (cursor);
  for (const later of pages.slice(1)) expect(later.containers).toEqual([]);
  return { path: pages[0]!.path, containers: pages[0]!.containers, projects: pages.flatMap((page) => page.projects) };
}

type ClientsPage = {
  clients: { id: string; name: string; counts: { projects: number } }[];
  unassigned: { counts: { projects: number } } | null;
  nextCursor: string | null;
};
async function clientRoots(who: Who, search = "") {
  const pages: ClientsPage[] = [];
  let cursor = "";
  do {
    const response = await as(who, "GET", `/hierarchy/clients?limit=1${search}${cursor}`);
    expect(response.statusCode, response.body).toBe(200);
    pages.push(response.json());
    cursor = pages.at(-1)!.nextCursor ? `&cursor=${pages.at(-1)!.nextCursor}` : "";
  } while (cursor);
  return { clients: pages.flatMap((page) => page.clients), unassigned: pages[0]!.unassigned };
}

describe("oracle: what a walk of every page reaches", () => {
  it.each(STAFF)("%s: exactly the ancestors of the projects that give them a place", { timeout: 60_000 }, async (who) => {
    const want = expected(who);
    const manager = who === "owner" || who === "pm";
    const { clients, unassigned } = await clientRoots(who);
    const under = (root: string | null) => want.placed.filter((p) => p.clientId === root).length;
    expect(clients.map((c) => [c.id, c.counts.projects])).toEqual(
      // By name: "Aurora client", "Beta client", "Client without projects".
      ["client-a", roots[1]!, roots[3]!].filter((id) => manager || under(id) > 0).map((id) => [id, under(id)]),
    );
    expect(unassigned).toEqual(under(null) > 0 ? { counts: { projects: under(null) } } : null);

    const containers: string[] = [];
    const reached: string[] = [];
    type Stop = [query: string, path: string[], containerId: string | null];
    const visit = async ([query, path, containerId]: Stop): Promise<Stop[]> => {
      const here = await level(who, query);
      expect(here.path.map((step) => step.id)).toEqual(path);
      for (const row of here.projects) {
        expect(all.get(row.id)!.containerId).toBe(containerId);
        expect(row.counts, row.id).toEqual({ videos: all.get(row.id)!.videos });
        reached.push(row.id);
      }
      for (const row of here.containers) {
        expect(row).toMatchObject({ name: folders.get(row.id)!.name, counts: want.counts.get(row.id), rowVersion: 0 });
        containers.push(row.id);
      }
      return here.containers.map((row) => [`parentId=${row.id}`, [...path, row.id], row.id]);
    };
    // Eight levels at a time; all are awaited, so nothing runs on into the next test.
    const queue: Stop[] = [...clients.map((c) => c.id), ...(unassigned ? ["none"] : [])].map((root) => [`clientId=${root}`, [root], null]);
    while (queue.length > 0) queue.push(...(await Promise.all(queue.splice(0, 8).map(visit))).flat());

    expect(containers.sort()).toEqual([...want.visible].sort());
    expect(reached.sort()).toEqual(want.placed.map((p) => p.id).sort());
    if (who === "tasked") expect([containers, reached, clients, unassigned]).toEqual([[], [], [], null]);
  });

  it("client: the same tree in one answer, from work they can open", async () => {
    const want = expected("client");
    expect(want.placed.length).toBeGreaterThan(5);
    const response = await as("client", "GET", "/portal/hierarchy");
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as {
      client: object;
      containers: (Node & { parentId: string | null })[];
      projects: (Node & { containerId: string | null })[];
    };
    expect(body.client).toEqual({ id: "client-a", name: "Aurora client" });
    expect(new Set(body.containers.map((row) => row.id))).toEqual(want.visible);
    expect(body.projects.map((row) => row.id).sort()).toEqual(want.placed.map((p) => p.id).sort());
    for (const row of body.containers) {
      expect([row.parentId, row.counts]).toEqual([folders.get(row.id)!.parentId, want.counts.get(row.id)]);
    }
    for (const row of body.projects) {
      expect([row.containerId, row.counts]).toEqual([all.get(row.id)!.containerId, { videos: all.get(row.id)!.shared }]);
    }
  });

  it.each(["editor", "tasked", "writer"] as const)("%s: a hidden container and an unknown id answer alike", async (who) => {
    const { visible } = expected(who);
    const unknown = await as(who, "GET", "/hierarchy/nodes?parentId=00000000-0000-4000-8000-00000000dead");
    expect(unknown.statusCode).toBe(404);
    const hidden = [...folders.keys()].filter((id) => !visible.has(id));
    expect(hidden.length).toBeGreaterThan(50);
    for (const id of hidden) {
      const response = await as(who, "GET", `/hierarchy/nodes?parentId=${id}`);
      expect([response.statusCode, response.body]).toEqual([404, unknown.body]);
    }
    const nobody = await as(who, "GET", `/hierarchy/nodes?clientId=${roots[3]}`);
    expect([nobody.statusCode, nobody.body]).toEqual([404, unknown.body]);
  });
});

describe("order, search and refusals", () => {
  it("lists projects by name or by date, once each", async () => {
    const at = [...folders.values()].map((f) => f.id).sort((a, b) => inside(b).length - inside(a).length)[0]!;
    const byName = (await level("pm", `parentId=${at}`, "name_asc")).projects.map((row) => row.name);
    expect(byName.length).toBeGreaterThan(3);
    expect(byName).toEqual([...byName].sort());
    const byDate = (await level("pm", `parentId=${at}`)).projects.map((row) => row.id);
    expect([...byDate].sort()).toEqual(inside(at).sort());
  });
  const inside = (id: string) => [...all.values()].filter((p) => p.containerId === id).map((p) => p.id);

  it("searches client names literally", async () => {
    expect((await clientRoots("pm", "&search=BETA")).clients.map((c) => c.name)).toEqual(["Beta client"]);
    expect((await clientRoots("pm", "&search=%25")).clients).toEqual([]);
    expect((await clientRoots("editor", "&search=without")).clients).toEqual([]);
  });

  it("refuses a parent of another client, a missing place and a cursor of another level", async () => {
    const mine = [...folders.values()].find((f) => f.clientId === "client-a")!;
    expect((await as("pm", "GET", `/hierarchy/nodes?clientId=${roots[1]}&parentId=${mine.id}`)).statusCode).toBe(404);
    expect((await as("pm", "GET", `/hierarchy/nodes?clientId=client-a&parentId=${mine.id}`)).statusCode).toBe(200);
    expect((await as("pm", "GET", "/hierarchy/nodes")).statusCode).toBe(400);
    const first = (await as("pm", "GET", "/hierarchy/nodes?clientId=none&limit=1")).json() as NodesPage;
    const crossed = await as("pm", "GET", `/hierarchy/nodes?clientId=client-a&limit=1&cursor=${first.nextCursor}`);
    expect([crossed.statusCode, crossed.json()]).toMatchObject([400, { code: "INVALID_CURSOR" }]);
  });

  it("keeps staff and client trees apart", async () => {
    for (const url of ["/hierarchy/clients", "/hierarchy/nodes?clientId=client-a", "/projects/project-a/workspace"]) {
      expect((await as("client", "GET", url)).statusCode, url).toBe(403);
    }
    for (const who of STAFF) expect((await as(who, "GET", "/portal/hierarchy")).statusCode).toBe(403);
  });
});

describe("the header of a Production Project", () => {
  it("shows its place, people without addresses, and what the caller may do", async () => {
    const [id] = [...assigned.editor].filter((p) => all.get(p)!.containerId !== null && all.get(p)!.clientId === "client-a");
    const { containerId } = all.get(id!)!;
    const steps: Folder[] = [];
    for (let at = containerId; at !== null; at = folders.get(at)!.parentId) steps.unshift(folders.get(at)!);
    const editor = (await as("editor", "GET", `/projects/${id}/workspace`)).json();
    expect(editor).toMatchObject({
      project: { id, client: { id: "client-a", name: "Aurora client" }, _perm: { actions: expect.arrayContaining(["view"]) } },
      path: [
        { nodeType: "client", id: "client-a", name: "Aurora client" },
        ...steps.map((f) => ({ nodeType: "container", id: f.id, name: f.name })),
      ],
      people: expect.arrayContaining([{ name: "Person editor", role: "editor" }]),
      tabs: ["normal"],
      sections: ["edited", "raw", "script"],
      canManageShares: false,
    });
    expect((await as("pm", "GET", `/projects/${id}/workspace`)).json()).toMatchObject({ path: editor.path, canManageShares: true });
  });

  it("names at most five people and counts the rest", async () => {
    const id = await makeProject({ clientId: null });
    for (const who of ["owner", "pm", "editor", "tasked", "writer"] as const) await assign(who, id);
    const { userId } = await inviteUser({ email: "sixth@starship.test", name: "Sixth", headers: { origin: "http://localhost:3000" } });
    await handle.db.insert(workspaceMembers).values({ id: "m-sixth", workspaceId: "a", userId, role: "editor" });
    await handle.db.insert(projectMemberAssignments).values({ id: "as-sixth", workspaceId: "a", projectId: id, memberId: "m-sixth" });
    const body = (await as("pm", "GET", `/projects/${id}/workspace`)).json() as { people: object[]; peopleCount: number };
    expect([body.people.length, body.peopleCount]).toEqual([5, 6]);
    await handle.db.delete(projects).where(eq(projects.id, id));
  });

  it("is 404 for staff with no part in the project", async () => {
    const id = [...all.keys()].find((p) => !assigned.writer.has(p))!;
    expect((await as("writer", "GET", `/projects/${id}/workspace`)).statusCode).toBe(404);
  });
});

describe("leaks", () => {
  it("a task-scoped editor meets no container name, path, client root or colleague", async () => {
    const list = (await as("tasked", "GET", "/projects?limit=100")).json() as { projects: { id: string }[] };
    expect(list.projects.length).toBeGreaterThan(10);
    const urls = ["/projects?limit=100", "/tasks?limit=100", "/tasks/kanban", `/search?q=${MARK}`, "/search?q=Film", "/current", "/hierarchy/clients"];
    for (const { id } of list.projects) urls.push(`/projects/${id}`, `/projects/${id}/workspace`, `/projects/${id}/videos`);
    for (const id of folders.keys()) urls.push(`/hierarchy/nodes?parentId=${id}`);
    for (const root of ["client-a", roots[1], "none"]) urls.push(`/hierarchy/nodes?clientId=${root}`);
    for (const url of urls) {
      const { body } = await as("tasked", "GET", url);
      expect(body.includes(MARK), url).toBe(false);
    }
    for (const { id } of list.projects) {
      expect((await as("tasked", "GET", `/projects/${id}/workspace`)).json()).toMatchObject({
        path: [],
        people: [],
        peopleCount: 0,
        sections: ["edited"],
        canManageShares: false,
      });
    }
  });

  it("a project of a task stays out of the tree of someone assigned elsewhere", async () => {
    const [onlyTask] = (
      await handle.pool.query(
        `select t.project_id as id from tasks t join projects p on p.id = t.project_id
          where t.assignee_id = (select user_id from workspace_members where id = 'm-editor') and p.container_id is not null`,
      )
    ).rows.filter((row: { id: string }) => !assigned.editor.has(row.id)) as { id: string }[];
    const body = (await as("editor", "GET", `/projects/${onlyTask!.id}/workspace`)).json();
    expect(body).toMatchObject({ project: { id: onlyTask!.id }, path: [], people: [] });
  });

  it("a client learns of no other branch, anywhere", async () => {
    const { visible } = expected("client");
    const hidden = [...folders.values()].filter((f) => !visible.has(f.id)).map((f) => f.name);
    const urls = ["/portal?limit=100", "/portal/hierarchy", `/search?q=${MARK}`, "/current", "/hierarchy/clients", "/hierarchy/nodes?clientId=client-a"];
    for (const id of folders.keys()) urls.push(`/hierarchy/nodes?parentId=${id}`);
    for (const url of urls) {
      const { body } = await as("client", "GET", url);
      expect(hidden.filter((name) => body.includes(`"${name}"`)), url).toEqual([]);
    }
  });
});

describe("cost", () => {
  it("every read costs the same for 1 row and for 50", async () => {
    const clientId = await makeClient("Cost");
    const top = await makeContainer({ clientId, name: "Top" });
    const add = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const child = await makeContainer({ clientId, parent: top });
        const project = await makeProject({ clientId, containerId: top.id });
        await makeProject({ clientId, containerId: child.id });
        await addVideo(project, "shared");
        await assign("editor", project);
      }
    };
    await add(1);
    const urls = [`/hierarchy/nodes?parentId=${top.id}&limit=50`, "/hierarchy/clients?limit=50", "/projects/project-a/workspace"];
    const cost = async () => {
      const result: Record<string, number> = {};
      for (const who of ["pm", "editor"] as const) for (const url of urls) result[`${who} ${url}`] = await queriesOf(() => as(who, "GET", url));
      result["client portal"] = await queriesOf(() => as("client", "GET", "/portal/hierarchy"));
      return result;
    };
    const one = await cost();
    await add(49);
    for (let n = 0; n < 45; n++) await makeProject({ clientId: await makeClient(`Many ${n}`) });
    const page = (await as("editor", "GET", urls[0]!)).json() as NodesPage;
    expect([page.projects.length, (await as("pm", "GET", urls[0]!)).json().containers.length]).toEqual([50, 50]);
    expect(await cost()).toEqual(one);
    for (const n of Object.values(one)) expect(n).toBeGreaterThan(3);
    console.log("queries", JSON.stringify(one));
    await handle.db.delete(projects).where(eq(projects.clientId, clientId));
    await handle.db.delete(projectContainers).where(eq(projectContainers.clientId, clientId));
  }, 30_000);
});

/** Every query of every pooled connection while `work` runs. */
async function queriesOf(work: () => Promise<unknown>): Promise<number> {
  const proto = (handle.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client.prototype;
  const original = proto.query;
  let queries = 0;
  proto.query = function (this: unknown, ...args: unknown[]) {
    queries += 1;
    return original.apply(this, args);
  };
  try {
    await work();
  } finally {
    proto.query = original;
  }
  return queries;
}
