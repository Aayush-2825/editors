/**
 * The statements of Tree A themselves (FOLDERS-V2-AND-HIERARCHY-PLAN §2–§4): what
 * they bring out of the database, and the one `UPDATE` that moves a subtree.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, clients, createRepository, eq, inArray, projectContainers, projects, workspaces } from "../src/index.js";
import { containerQueries } from "../src/repository/containers.js";
import { createTempDatabase } from "./temp-database.js";

let database: Awaited<ReturnType<typeof createTempDatabase>>;
/** Every row any statement brought back, as text. */
let brought: string[] = [];
let queries: ReturnType<typeof containerQueries>;

const uuid = (letter: string) => `00000000-0000-4000-8000-00000000000${letter}`;
const [A, B, C, D, E] = [..."abcde"].map(uuid) as [string, string, string, string, string];

/** a ─ b ─ c (project "seen") and b ─ d (project "secret"); e, alone. */
const TREE = [
  [A, null, 1],
  [B, A, 2],
  [C, B, 3],
  [D, B, 3],
  [E, null, 1],
] as const;

beforeAll(async () => {
  database = await createTempDatabase("containers");
  const db = database.handle.db;
  await db.insert(workspaces).values({ id: "w", name: "W", slug: "w" });
  const repo = createRepository(db).scoped({ workspaceId: "w" });
  await repo.insert(clients).values({ id: "k", name: "K" });
  for (const [id, parentId, depth] of TREE) {
    await repo.insert(projectContainers).values({ id, clientId: "k", parentId, depth, name: `name-${id.at(-1)}` });
  }
  await repo.insert(projects).values([
    { id: "seen", name: "Seen", clientId: "k", containerId: C },
    { id: "secret", name: "Secret", clientId: "k", containerId: D },
  ]);
  queries = containerQueries(
    {
      execute: (async (query: never) => {
        const result = await db.execute(query);
        brought.push(JSON.stringify(result.rows));
        return result;
      }) as unknown as typeof db.execute,
    },
    "w",
  );
}, 60_000);
afterAll(() => database?.drop());

const placed = inArray(projects.id, ["seen"]);
const state = () =>
  database.handle.db
    .select({ id: projectContainers.id, parent: projectContainers.parentId, depth: projectContainers.depth, v: projectContainers.rowVersion })
    .from(projectContainers)
    .orderBy(asc(projectContainers.id));

describe("reads", () => {
  it("no statement brings the name of a hidden container or project out of the database", async () => {
    brought = [];
    expect(await queries.children({ rootKey: "k", parentId: null, placed })).toEqual([
      { id: A, name: "name-a", rowVersion: 0, containers: 2, projects: 1 },
    ]);
    const tree = await queries.placedTree(placed, eq(projects.id, projects.id));
    expect(tree.containers.map((row) => row.id)).toEqual([A, B, C]);
    expect(brought).toHaveLength(2);
    expect(brought.join()).toContain("name-c");
    expect(brought.join()).not.toMatch(/name-[de]|Secret/);
  });

  it("the tree is in the order of the lists: by code point, whatever the plane", async () => {
    // As UTF-16 the emoji (a surrogate pair) would come before the full-width letter.
    const rename = (name: string, id: string) =>
      database.handle.db.update(projectContainers).set({ name }).where(eq(projectContainers.id, id));
    await rename("\u{1F600}", C);
    await rename("\uFF5A", D);
    const listed = await queries.children({ rootKey: "k", parentId: B, placed: undefined });
    const tree = await queries.placedTree(inArray(projects.id, ["seen", "secret"]), eq(projects.id, projects.id));
    await rename("name-c", C);
    await rename("name-d", D);
    expect(listed.map((row) => row.id)).toEqual([D, C]);
    expect(tree.containers.filter((row) => row.parentId === B).map((row) => row.id)).toEqual([D, C]);
  });

  it("a manager sees every container, empty ones too, with whole counts", async () => {
    expect(await queries.children({ rootKey: "k", parentId: null, placed: undefined })).toMatchObject([
      { id: A, containers: 3, projects: 2 },
      { id: E, containers: 0, projects: 0 },
    ]);
    expect(await queries.children({ rootKey: "none", parentId: null, placed: undefined })).toEqual([]);
  });
});

describe("move", () => {
  it("changes nothing for an old copy", async () => {
    const before = await state();
    expect(await queries.move({ id: B, expectedRowVersion: 7, parentId: E, shift: 0 })).toBe(false);
    expect(await state()).toEqual(before);
  });

  it("carries the subtree in one statement and versions only the top", async () => {
    brought = [];
    expect(await queries.move({ id: B, expectedRowVersion: 0, parentId: null, shift: -1 })).toBe(true);
    expect(brought).toHaveLength(1);
    expect(await state()).toEqual([
      { id: A, parent: null, depth: 1, v: 0 },
      { id: B, parent: null, depth: 1, v: 1 },
      { id: C, parent: B, depth: 2, v: 0 },
      { id: D, parent: B, depth: 2, v: 0 },
      { id: E, parent: null, depth: 1, v: 0 },
    ]);
    // In two statements the foreign key fails between them.
    await expect(
      database.handle.db.update(projectContainers).set({ parentId: A, depth: 2 }).where(eq(projectContainers.id, B)),
    ).rejects.toMatchObject({ cause: { constraint: "project_containers_parent_fk" } });
    expect(await queries.subtree(B)).toEqual([
      { id: B, depth: 1 },
      { id: C, depth: 2 },
      { id: D, depth: 2 },
    ]);
  });
});
