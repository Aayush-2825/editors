/**
 * Tree A, commands (FOLDERS-V2-AND-HIERARCHY-PLAN §4, §5, §14): what each change
 * does and refuses, and every race of §4 in both orders.
 */
import { randomUUID } from "node:crypto";
import { auditLogs, clientProjectAccess, desc, eq, projectContainers, projects } from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle, snapshot, stopHarness } from "../test/fixtures.js";
import {
  addVideo,
  as,
  assign,
  grant,
  makeClient,
  makeContainer,
  makeProject,
  startHierarchyHarness,
  type Who,
} from "../test/hierarchy-harness.js";
import { inOrder } from "../test/in-order.js";

beforeAll(startHierarchyHarness, 60_000);
afterAll(stopHarness);

let clientId: string;
beforeEach(async () => {
  clientId = await makeClient();
});

const folder = (parent?: { id: string; depth: number }, name?: string) => makeContainer({ clientId, parent, name });
/** A chain of `n` containers, from the top. */
async function chain(n: number) {
  const made: Awaited<ReturnType<typeof folder>>[] = [];
  for (let i = 0; i < n; i++) made.push(await folder(made.at(-1)));
  return made;
}

const create = (body: object, who: Who = "pm") => as(who, "POST", "/hierarchy/containers", body);
const rename = (id: string, name: string, expectedRowVersion = 0, who: Who = "pm") =>
  as(who, "PATCH", `/hierarchy/containers/${id}`, { name, expectedRowVersion });
const move = (id: string, parentId: string | null, expectedRowVersion = 0, who: Who = "pm") =>
  as(who, "POST", `/hierarchy/containers/${id}/move`, { parentId, expectedRowVersion });
const remove = (id: string, expectedRowVersion = 0, who: Who = "pm") =>
  as(who, "DELETE", `/hierarchy/containers/${id}?expectedRowVersion=${expectedRowVersion}`);
const place = (id: string, containerId: string | null, expectedContainerId: string | null = null, who: Who = "pm") =>
  as(who, "PUT", `/projects/${id}/placement`, { containerId, expectedContainerId });

type Response = Awaited<ReturnType<typeof as>>;
const outcome = (response: Response) =>
  response.statusCode < 300 ? response.statusCode : `${response.statusCode} ${(response.json() as { code: string }).code}`;
const rowOf = async (id: string) => (await handle.db.select().from(projectContainers).where(eq(projectContainers.id, id)))[0]!;
const projectOf = async (id: string) => (await handle.db.select().from(projects).where(eq(projects.id, id)))[0];
const lastAudit = async (id: string) =>
  (await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, id)).orderBy(desc(auditLogs.createdAt)).limit(1))[0];

/** Every live container under the client hangs from the top, at the depth it says. */
async function expectSoundTree() {
  const rows = (await handle.db.select().from(projectContainers).where(eq(projectContainers.clientId, clientId))).filter((row) => !row.deletedAt);
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const row of rows) {
    let steps = 1;
    for (let at = row; at.parentId !== null; at = byId.get(at.parentId)!, steps++) {
      expect(byId.has(at.parentId), "a live parent").toBe(true);
      expect(steps).toBeLessThanOrEqual(5);
    }
    expect(row.depth).toBe(steps);
  }
}

describe("create", () => {
  it("makes a container under a client, in another, and under no client", async () => {
    const top = await create({ clientId, name: "  Campaigns " });
    expect(top.statusCode, top.body).toBe(201);
    const { container } = top.json();
    expect(container).toEqual({ nodeType: "container", id: container.id, parentId: null, name: "Campaigns", rowVersion: 0 });
    const inner = (await create({ parentId: container.id, name: "Spring" })).json().container;
    expect(await rowOf(inner.id)).toMatchObject({ clientId, parentId: container.id, depth: 2, workspaceId: "a" });
    expect(await lastAudit(inner.id)).toMatchObject({
      action: "project_container.created",
      targetType: "project_container",
      metadata: { name: "Spring", clientId, parentId: container.id },
    });
    const loose = await create({ clientId: "none", name: `Loose ${randomUUID()}` });
    expect((await rowOf(loose.json().container.id)).clientId).toBeNull();
  });

  it("answers a repeated key with the first answer, and needs a key", async () => {
    const headers = { "idempotency-key": randomUUID() };
    const body = { clientId, name: "Once" };
    const [first, again] = [await as("pm", "POST", "/hierarchy/containers", body, headers), await as("pm", "POST", "/hierarchy/containers", body, headers)];
    expect([again.statusCode, again.json()]).toEqual([201, first.json()]);
    expect(outcome(await as("pm", "POST", "/hierarchy/containers", body, {}))).toBe("400 IDEMPOTENCY_KEY_REQUIRED");
  });

  it("refuses a sixth level, a taken name, and a place that is not there", async () => {
    const levels = await chain(5);
    expect(outcome(await create({ parentId: levels[4]!.id, name: "Six" }))).toBe("422 CONTAINER_DEPTH_LIMIT");
    await folder(undefined, "Reels");
    expect(outcome(await create({ clientId, name: "reels" }))).toBe("409 CONTAINER_NAME_TAKEN");
    expect(outcome(await create({ parentId: levels[0]!.id, name: "Reels" }))).toBe(201);
    expect(outcome(await create({ clientId: "nobody", name: "X" }))).toBe("404 CLIENT_NOT_FOUND");
    expect((await create({ parentId: randomUUID(), name: "X" })).statusCode).toBe(404);
    expect((await create({ clientId: "client-a", parentId: levels[0]!.id, name: "X" })).statusCode).toBe(404);
    for (const body of [{ name: "X" }, { clientId, name: " " }, { clientId, name: "x".repeat(141) }, { clientId, name: "a\0b" }]) {
      expect((await create(body)).statusCode).toBe(400);
    }
  });

  it("stops at 200 in one parent and 500 under one client", async () => {
    const [first, second, third] = [await folder(), await folder(), await folder()];
    const fill = (parentId: string, from: number, to: number) =>
      handle.pool.query(
        `insert into project_containers (id, workspace_id, client_id, parent_id, depth, name)
         select gen_random_uuid()::text, 'a', $1, $2, 2, 'n' || n from generate_series($3::int, $4::int) n`,
        [clientId, parentId, from, to],
      );
    await fill(first.id, 1, 199);
    expect(outcome(await create({ parentId: first.id, name: "200th" }))).toBe(201);
    expect(outcome(await create({ parentId: first.id, name: "201st" }))).toBe("409 CONTAINER_LIMIT");
    expect(outcome(await move(third.id, first.id))).toBe("409 CONTAINER_LIMIT");
    await fill(second.id, 1, 200);
    await fill(third.id, 1, 96); // 3 + 200 + 200 + 96 = 499
    expect(outcome(await create({ clientId, name: "500th" }))).toBe(201);
    expect(outcome(await create({ clientId, name: "501st" }))).toBe("409 CONTAINER_LIMIT");
    // A full client can still be rearranged.
    const [row] = await handle.db.select().from(projectContainers).where(eq(projectContainers.parentId, third.id)).limit(1);
    expect(outcome(await move(row!.id, null))).toBe(200);
  });
});

describe("rename", () => {
  it("renames the copy the caller saw", async () => {
    const { id } = await folder(undefined, "Old");
    await folder(undefined, "Taken");
    expect((await rename(id, "New")).json()).toMatchObject({ container: { id, name: "New", rowVersion: 1 } });
    expect(await lastAudit(id)).toMatchObject({ action: "project_container.renamed", metadata: { from: "Old", to: "New" } });
    const stale = await rename(id, "Newer");
    expect(outcome(stale)).toBe("409 STALE_RESOURCE");
    expect(stale.json()).toMatchObject({ current: { id, name: "New", rowVersion: 1 } });
    expect(outcome(await rename(id, "TAKEN", 1))).toBe("409 CONTAINER_NAME_TAKEN");
    expect(outcome(await rename(id, "NEW", 1))).toBe(200);
  });
});

describe("move", () => {
  it("carries everything below, and versions only the container moved", async () => {
    const [top, middle, leaf] = await chain(3);
    const other = await folder();
    const project = await makeProject({ clientId, containerId: leaf!.id });
    expect((await move(middle!.id, other.id)).json()).toMatchObject({ container: { parentId: other.id, rowVersion: 1 } });
    expect((await move(middle!.id, null, 1)).json()).toMatchObject({ container: { parentId: null, rowVersion: 2 } });
    expect([(await rowOf(middle!.id)).depth, (await rowOf(leaf!.id)).depth, (await rowOf(leaf!.id)).rowVersion]).toEqual([1, 2, 0]);
    expect((await projectOf(project))!.containerId).toBe(leaf!.id);
    expect(await lastAudit(middle!.id)).toMatchObject({ action: "project_container.moved", metadata: { from: other.id, to: null } });
    expect(outcome(await move(top!.id, leaf!.id))).toBe(200);
    await expectSoundTree();
  });

  it("refuses itself, what is below it, another client, a sixth level, a taken name and an old copy", async () => {
    const [top, middle, leaf] = await chain(3);
    const elsewhere = await makeContainer({ clientId: "client-a" });
    for (const target of [top!.id, middle!.id, leaf!.id, elsewhere.id]) {
      expect(outcome(await move(top!.id, target))).toBe("422 CONTAINER_MOVE_INVALID");
    }
    const deep = await makeContainer({ clientId, parent: leaf });
    expect(outcome(await move((await chain(2))[0]!.id, deep.id))).toBe("422 CONTAINER_DEPTH_LIMIT");
    await folder(top, "Same");
    expect(outcome(await move((await folder(undefined, "SAME")).id, top!.id))).toBe("409 CONTAINER_NAME_TAKEN");
    expect(outcome(await move(middle!.id, null, 4))).toBe("409 STALE_RESOURCE");
    expect((await move(middle!.id, randomUUID())).statusCode).toBe(404);
    await expectSoundTree();
  });

  it("changes nothing when it is there already", async () => {
    const [top, middle] = await chain(2);
    expect((await move(middle!.id, top!.id)).json()).toMatchObject({ container: { rowVersion: 0 } });
    expect(await lastAudit(middle!.id)).toBeUndefined();
  });
});

describe("delete", () => {
  it("refuses while anything is inside, then detaches and remembers the place", async () => {
    const [top, middle] = await chain(2);
    expect(outcome(await remove(top!.id))).toBe("409 CONTAINER_NOT_EMPTY");
    const project = await makeProject({ clientId, containerId: middle!.id });
    expect(outcome(await remove(middle!.id))).toBe("409 CONTAINER_NOT_EMPTY");
    expect(outcome(await place(project, null, middle!.id))).toBe(200);
    expect(outcome(await remove(middle!.id, 3))).toBe("409 STALE_RESOURCE");
    const before = Date.now();
    expect((await remove(middle!.id)).json()).toEqual({ deleted: true, containerId: middle!.id });
    const row = await rowOf(middle!.id);
    expect(row).toMatchObject({ parentId: null, depth: 1, deletedFromId: top!.id, deletedById: expect.any(String), rowVersion: 1 });
    expect(Math.round((row.purgeAfter!.getTime() - before) / 86_400_000)).toBe(30);
    expect(await lastAudit(middle!.id)).toMatchObject({ action: "project_container.deleted", metadata: { parentId: top!.id } });
    // Gone for every command and read, and its name is free.
    expect((await remove(middle!.id, 1)).statusCode).toBe(404);
    expect((await rename(middle!.id, "Back", 1)).statusCode).toBe(404);
    expect((await as("pm", "GET", `/hierarchy/nodes?parentId=${middle!.id}`)).statusCode).toBe(404);
    expect(outcome(await create({ parentId: top!.id, name: row.name }))).toBe(201);
  });
});

describe("a project in a container", () => {
  it("is placed and taken out, without looking worked on", async () => {
    const [here, there] = [await folder(), await folder()];
    const id = await makeProject({ clientId });
    const { updatedAt } = (await projectOf(id))!;
    expect((await place(id, here.id)).json()).toEqual({ project: { id, containerId: here.id } });
    expect(await lastAudit(id)).toMatchObject({ action: "project.placed", targetType: "project", metadata: { from: null, to: here.id } });
    expect(outcome(await place(id, there.id))).toBe("409 PROJECT_MOVED");
    expect(outcome(await place(id, there.id, here.id))).toBe(200);
    expect(outcome(await place(id, null, there.id))).toBe(200);
    expect((await projectOf(id))!.updatedAt).toEqual(updatedAt);
    expect(outcome(await place(id, (await makeContainer({ clientId: "client-a" })).id))).toBe("422 CONTAINER_MOVE_INVALID");
    expect((await place(id, randomUUID())).statusCode).toBe(404);
  });

  it("is created in one, of its own client only", async () => {
    const here = await folder();
    const body = { name: "Film", clientId, containerId: here.id };
    const made = await as("pm", "POST", "/projects", body);
    expect(made.statusCode, made.body).toBe(201);
    expect((await projectOf(made.json().project.id))!.containerId).toBe(here.id);
    expect(outcome(await as("pm", "POST", "/projects", { ...body, clientId: "client-a" }))).toBe("422 CONTAINER_MOVE_INVALID");
    expect(outcome(await as("pm", "POST", "/projects", { ...body, clientId: null }))).toBe("422 CONTAINER_MOVE_INVALID");
    expect((await as("pm", "POST", "/projects", { ...body, containerId: randomUUID() })).statusCode).toBe(404);
  });

  it("leaves its container when its client changes, and only then", async () => {
    const here = await folder();
    const id = await makeProject({ clientId, containerId: here.id });
    expect(outcome(await as("pm", "PATCH", `/projects/${id}`, { name: "Renamed", clientId }))).toBe(200);
    expect((await projectOf(id))!.containerId).toBe(here.id);
    expect(outcome(await as("pm", "PATCH", `/projects/${id}`, { clientId: "client-a" }))).toBe(200);
    expect(await projectOf(id)).toMatchObject({ clientId: "client-a", containerId: null });
    expect(outcome(await as("pm", "PATCH", `/projects/${id}`, { clientId: null }))).toBe(200);
    expect(await projectOf(id)).toMatchObject({ clientId: null, containerId: null });
  });
});

describe("who may change the tree", () => {
  it("only managers: others are refused what they see, and told nothing of the rest", async () => {
    const seen = await makeContainer({ clientId: "client-a" });
    const hidden = await makeContainer({ clientId: "client-a" });
    const inSeen = await makeProject({ clientId: "client-a", containerId: seen.id });
    await assign("editor", inSeen);
    await assign("writer", inSeen);
    await addVideo(inSeen, "shared");
    await grant(inSeen);
    const before = await snapshot("a");
    for (const who of ["editor", "writer", "tasked", "client"] as const) {
      expect((await create({ clientId: "client-a", name: "Mine" }, who)).statusCode).toBe(403);
      for (const [target, status] of [[seen, who === "tasked" ? 404 : 403], [hidden, 404]] as const) {
        const answers = [await rename(target.id, "Mine", 0, who), await move(target.id, null, 0, who), await remove(target.id, 0, who)];
        expect(answers.map((response) => response.statusCode), who).toEqual([status, status, status]);
      }
      expect((await place(inSeen, null, seen.id, who)).statusCode).toBe(who === "tasked" ? 404 : 403);
    }
    expect(await snapshot("a")).toEqual(before);
    expect(outcome(await rename(seen.id, "Owner's", 0, "owner"))).toBe(200);
  });
});

describe("races (§4)", () => {
  const root = () => ({ table: "clients", id: clientId, lock: "FOR NO KEY UPDATE" }) as const;
  /** Both orders of two requests over the same fixture; `make` builds a new one for each. */
  async function bothOrders<T>(
    make: () => Promise<T>,
    a: (fixture: T) => PromiseLike<Response>,
    b: (fixture: T) => PromiseLike<Response>,
    held: (fixture: T) => Parameters<typeof inOrder>[0] = root,
  ) {
    const results: { fixture: T; a: string | number; b: string | number }[] = [];
    for (const aFirst of [true, false]) {
      clientId = await makeClient();
      const fixture = await make();
      const [x, y] = await inOrder(held(fixture), () => (aFirst ? a : b)(fixture), () => (aFirst ? b : a)(fixture));
      results.push({ fixture, a: outcome(aFirst ? x : y), b: outcome(aFirst ? y : x) });
      await expectSoundTree();
    }
    return results as [(typeof results)[0], (typeof results)[0]];
  }

  it("move × move, into each other: never a loop", async () => {
    const [first, second] = await bothOrders(
      async () => [await folder(), await folder()] as const,
      ([a, b]) => move(a.id, b.id),
      ([a, b]) => move(b.id, a.id),
    );
    expect([first.a, first.b]).toEqual([200, "422 CONTAINER_MOVE_INVALID"]);
    expect([second.a, second.b]).toEqual(["422 CONTAINER_MOVE_INVALID", 200]);
  });

  it("move × move of one container", async () => {
    const [first, second] = await bothOrders(
      async () => [await folder(), await folder(), await folder()] as const,
      ([it, x]) => move(it.id, x.id),
      ([it, , y]) => move(it.id, y.id),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([200, "409 STALE_RESOURCE", "409 STALE_RESOURCE", 200]);
    expect((await rowOf(second.fixture[0].id)).parentId).toBe(second.fixture[2].id);
  });

  it("two moves that together pass the depth limit", async () => {
    // Four levels under one make five; one, carrying them, then has no room under another.
    const [first, second] = await bothOrders(
      async () => ({ four: (await chain(4))[0]!, one: await folder(), into: await folder() }),
      ({ four, one }) => move(four.id, one.id),
      ({ one, into }) => move(one.id, into.id),
    );
    expect([first.a, first.b]).toEqual([200, "422 CONTAINER_DEPTH_LIMIT"]);
    expect([second.a, second.b]).toEqual(["422 CONTAINER_DEPTH_LIMIT", 200]);
  });

  it("move × delete of the target", async () => {
    const [first, second] = await bothOrders(
      async () => [await folder(), await folder()] as const,
      ([it, target]) => move(it.id, target.id),
      ([, target]) => remove(target.id),
    );
    expect([first.a, first.b]).toEqual([200, "409 CONTAINER_NOT_EMPTY"]);
    expect([second.a, second.b]).toEqual(["404 NOT_FOUND", 200]);
  });

  it("create × delete of the parent, for a container and for a project", async () => {
    const makers = [
      (parent: { id: string }) => create({ parentId: parent.id, name: "Child" }),
      (parent: { id: string }) => as("pm", "POST", "/projects", { name: "Child", clientId, containerId: parent.id }),
    ];
    for (const make of makers) {
      const [first, second] = await bothOrders(() => folder(), make, (parent) => remove(parent.id));
      expect([first.a, first.b]).toEqual([201, "409 CONTAINER_NOT_EMPTY"]);
      expect([second.a, second.b]).toEqual(["404 NOT_FOUND", 200]);
      expect(await handle.db.select().from(projects).where(eq(projects.containerId, second.fixture.id))).toEqual([]);
    }
  });

  it("create × create with one name", async () => {
    const [first, second] = await bothOrders(
      async () => null,
      () => create({ clientId, name: "Twice" }),
      () => create({ clientId, name: "twice" }),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([201, "409 CONTAINER_NAME_TAKEN", "409 CONTAINER_NAME_TAKEN", 201]);
  });

  it("place a project × change its client: it ends in a container of its own client, or in none", async () => {
    const [first, second] = await bothOrders(
      async () => ({ box: await folder(), project: await makeProject({ clientId }) }),
      ({ box, project }) => place(project, box.id),
      ({ project }) => as("pm", "PATCH", `/projects/${project}`, { clientId: "client-a" }),
    );
    expect([first.a, first.b]).toEqual([200, 200]);
    expect([second.a, second.b]).toEqual(["409 PROJECT_MOVED", 200]);
    for (const { fixture } of [first, second]) {
      expect(await projectOf(fixture.project)).toMatchObject({ clientId: "client-a", containerId: null });
    }
  });

  it("the root lock lets ordinary inserts under the client through", async () => {
    const project = await makeProject({ clientId });
    const other = await handle.pool.connect();
    try {
      // What an insert that points at the client and the workspace holds until it commits.
      await other.query("BEGIN");
      await other.query("SELECT 1 FROM clients WHERE id = $1 FOR KEY SHARE", [clientId]);
      await other.query("SELECT 1 FROM workspaces WHERE id = 'a' FOR KEY SHARE");
      expect(outcome(await create({ clientId, name: "Meanwhile" }))).toBe(201);
      expect(outcome(await create({ clientId: "none", name: `Meanwhile ${randomUUID()}` }))).toBe(201);
      expect(outcome(await as("pm", "PATCH", `/projects/${project}`, { clientId: null }))).toBe(200);
    } finally {
      await other.query("ROLLBACK");
      other.release();
    }
  });

  it("two changes of client: the second is told", async () => {
    const other = await makeClient();
    const [first, second] = await bothOrders(
      () => makeProject({ clientId }),
      (project) => as("pm", "PATCH", `/projects/${project}`, { clientId: "client-a" }),
      (project) => as("pm", "PATCH", `/projects/${project}`, { clientId: other }),
    );
    expect([first.a, first.b, second.a, second.b]).toEqual([200, "409 STALE_RESOURCE", "409 STALE_RESOURCE", 200]);
  });

  it("place × delete the project: 404 or placed, no orphan", async () => {
    const [first, second] = await bothOrders(
      async () => ({ box: await folder(), project: await makeProject({ clientId }) }),
      ({ box, project }) => place(project, box.id),
      ({ project }) => as("pm", "DELETE", `/projects/${project}`),
      ({ project }) => ({ table: "projects", id: project }),
    );
    expect([first.a, first.b]).toEqual([200, 200]);
    expect([second.a, second.b]).toEqual(["404 PROJECT_NOT_FOUND", 200]);
    for (const { fixture } of [first, second]) expect((await projectOf(fixture.project))!.deletedAt).not.toBeNull();
  });

  it("a grant removed × a client reading the tree: never a name without a project under it", async () => {
    const box = await makeContainer({ clientId: "client-a", name: "Flickering" });
    const inner = await makeContainer({ clientId: "client-a", parent: box });
    const project = await makeProject({ clientId: "client-a", containerId: inner.id });
    await addVideo(project, "shared");
    let [there, gone, reading] = [0, 0, true];
    const toggle = (async () => {
      while (reading) {
        await grant(project);
        await new Promise((resolve) => setTimeout(resolve, 5));
        await handle.db.delete(clientProjectAccess).where(eq(clientProjectAccess.projectId, project));
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    })();
    try {
      for (let n = 0; n < 40; n++) {
        for (const response of await Promise.all([1, 2, 3].map(() => as("client", "GET", "/portal/hierarchy")))) {
          const { containers, projects: shown } = response.json() as { containers: { id: string; counts: { projects: number } }[]; projects: { id: string }[] };
          const [hasBox, hasProject] = [containers.some((row) => row.id === box.id), shown.some((row) => row.id === project)];
          expect(hasBox).toBe(hasProject);
          expect(containers.every((row) => row.counts.projects > 0)).toBe(true);
          if (hasBox) there++;
          else gone++;
        }
      }
    } finally {
      reading = false;
      await toggle;
    }
    expect([there > 0, gone > 0]).toEqual([true, true]);
  }, 30_000);
});
