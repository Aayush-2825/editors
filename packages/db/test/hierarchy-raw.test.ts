/**
 * Migration 0023 (P1-A): the two trees. What the database refuses by itself,
 * whatever the application does (FOLDERS-V2 §2.2, §2.3, §7).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTempDatabase } from "./temp-database.js";

let database: Awaited<ReturnType<typeof createTempDatabase>>;

const q = async <Row extends object = Record<string, unknown>>(text: string, values: unknown[] = []) =>
  (await database.handle.pool.query<Row>(text, values)).rows;

const insert = async (table: string, row: Record<string, unknown>) => {
  const names = Object.keys(row);
  await q(
    `insert into ${table} (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
  return row.id as string;
};

/** A container of client `acme` in workspace `a`, unless told otherwise. */
const container = (parentId: string | null, depth: number, over: Record<string, unknown> = {}) => {
  const id = randomUUID();
  return insert("project_containers", { id, workspace_id: "a", client_id: "acme", parent_id: parentId, depth, name: id, ...over });
};
const folder = (parentId: string | null, depth: number, over: Record<string, unknown> = {}) => {
  const id = randomUUID();
  return insert("raw_folders", { id, workspace_id: "a", project_id: "p1", parent_id: parentId, depth, name: id, ...over });
};
const file = (over: Record<string, unknown> = {}) =>
  insert("project_files", {
    id: randomUUID(),
    workspace_id: "a",
    project_id: "p1",
    name: "raw.mov",
    kind: "raw",
    mime_type: "video/quicktime",
    size_bytes: 1,
    object_key: `workspaces/a/uploads/${randomUUID()}/original`,
    uploaded_by: "u1",
    ...over,
  });
const assign = (over: Record<string, unknown>) =>
  insert("raw_assignments", { id: randomUUID(), workspace_id: "a", project_id: "p1", member_id: "m1", ...over });

const violates = (constraint: string, code = "23503") => ({ code, constraint });

beforeAll(async () => {
  database = await createTempDatabase("hierarchy_raw");
  await insert("users", { id: "u1", name: "Asha", email: "asha@a.test" });
  for (const ws of ["a", "b"]) {
    await insert("workspaces", { id: ws, name: ws, slug: ws });
  }
  await insert("clients", { id: "acme", workspace_id: "a", name: "Acme" });
  await insert("clients", { id: "globex", workspace_id: "a", name: "Globex" });
  await insert("clients", { id: "other", workspace_id: "b", name: "Other" });
  await insert("workspace_members", { id: "m1", workspace_id: "a", user_id: "u1", role: "editor" });
  await insert("projects", { id: "p1", workspace_id: "a", client_id: "acme", name: "P1" });
  await insert("projects", { id: "p2", workspace_id: "a", client_id: "acme", name: "P2" });
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

describe("project_containers", () => {
  it("takes a child one level below its parent, five levels deep, and no deeper", async () => {
    let parent: string | null = null;
    for (let depth = 1; depth <= 5; depth += 1) parent = await container(parent, depth);
    await expect(container(parent, 6)).rejects.toMatchObject(violates("project_containers_depth_check", "23514"));
  });

  it("refuses a wrong depth", async () => {
    const top = await container(null, 1);
    await expect(container(top, 3)).rejects.toMatchObject(violates("project_containers_parent_fk"));
    await expect(container(top, 1)).rejects.toMatchObject(violates("project_containers_top_check", "23514"));
    await expect(container(null, 2)).rejects.toMatchObject(violates("project_containers_top_check", "23514"));
  });

  it("refuses a loop, whatever depths are written", async () => {
    const a = await container(null, 1);
    const b = await container(a, 2);
    const c = await container(b, 3);
    await expect(q(`update project_containers set parent_id = $1, depth = 4 where id = $2`, [c, b])).rejects.toMatchObject(
      violates("project_containers_parent_fk"),
    );
    await expect(q(`update project_containers set parent_id = id, depth = 2 where id = $1`, [a])).rejects.toMatchObject(
      violates("project_containers_parent_fk"),
    );
  });

  it("refuses a parent under another client, under no client, or in another workspace", async () => {
    const top = await container(null, 1);
    const inB = await container(null, 1, { workspace_id: "b", client_id: "other" });
    await expect(container(top, 2, { client_id: "globex" })).rejects.toMatchObject(violates("project_containers_parent_fk"));
    await expect(container(top, 2, { client_id: null })).rejects.toMatchObject(violates("project_containers_parent_fk"));
    await expect(container(inB, 2)).rejects.toMatchObject(violates("project_containers_parent_fk"));
    await expect(container(null, 1, { client_id: "other" })).rejects.toMatchObject(violates("project_containers_ws_client_fk"));
  });

  it("holds one live name per parent, ignoring case", async () => {
    const top = await container(null, 1);
    await container(top, 2, { name: "Reels" });
    await expect(container(top, 2, { name: "REELS" })).rejects.toMatchObject(violates("project_containers_live_name_uidx", "23505"));
    await container(null, 1, { name: "Reels" });
    await expect(container(null, 1, { name: "reels" })).rejects.toMatchObject(violates("project_containers_live_name_uidx", "23505"));
    // Another client's root, the client-less root and a deleted folder do not count.
    await container(null, 1, { name: "Reels", client_id: "globex" });
    await container(null, 1, { name: "Reels", client_id: null });
    await container(null, 1, { name: "Reels", deleted_at: new Date(), purge_after: new Date() });
  });

  it("refuses a blank or long name, and a deletion without a purge date", async () => {
    await expect(container(null, 1, { name: "   " })).rejects.toMatchObject(violates("project_containers_name_check", "23514"));
    await expect(container(null, 1, { name: "x".repeat(141) })).rejects.toMatchObject(violates("project_containers_name_check", "23514"));
    await expect(container(null, 1, { deleted_at: new Date() })).rejects.toMatchObject(violates("project_containers_deleted_check", "23514"));
  });

  it("moves a subtree of 100 in one UPDATE and refuses it in two", async () => {
    const target = await container(null, 1);
    const top = await container(null, 1);
    const middle = await container(top, 2);
    for (let i = 0; i < 98; i += 1) await container(middle, 3);
    const subtree = `with recursive sub as (
      select id from project_containers where id = $1
      union all select c.id from project_containers c join sub on c.parent_id = sub.id)`;

    await expect(q(`update project_containers set parent_id = $2, depth = 2 where id = $1`, [top, target])).rejects.toMatchObject(
      violates("project_containers_parent_fk"),
    );
    const moved = await q(
      `${subtree} update project_containers c set depth = c.depth + 1,
         parent_id = case when c.id = $1 then $2 else c.parent_id end
       from sub where c.id = sub.id returning c.id`,
      [top, target],
    );
    expect(moved).toHaveLength(100);
    expect(await q(`select distinct depth from project_containers where parent_id = $1`, [middle])).toEqual([{ depth: 4 }]);
  });
});

describe("projects.container_id", () => {
  it("takes a container of the project's own client only", async () => {
    const acme = await container(null, 1);
    const globex = await container(null, 1, { client_id: "globex" });
    const clientless = await container(null, 1, { client_id: null });
    const place = (id: string) => q(`update projects set container_id = $1 where id = 'p2'`, [id]);
    await expect(place(globex)).rejects.toMatchObject(violates("projects_container_fk"));
    await expect(place(clientless)).rejects.toMatchObject(violates("projects_container_fk"));
    await place(acme);

    // A new client must clear the placement in the same statement.
    await expect(q(`update projects set client_id = 'globex' where id = 'p2'`)).rejects.toMatchObject(violates("projects_container_fk"));
    await q(`update projects set client_id = 'globex', container_id = null where id = 'p2'`);
    await q(`update projects set client_id = null, container_id = $1 where id = 'p2'`, [clientless]);
    await q(`update projects set client_id = 'acme', container_id = null where id = 'p2'`);
  });

  it("keeps a container that holds a project, and a client that holds a container", async () => {
    await insert("clients", { id: "initech", workspace_id: "a", name: "Initech" });
    const id = await container(null, 1, { client_id: "initech" });
    await insert("projects", { id: "p3", workspace_id: "a", client_id: "initech", container_id: id, name: "P3" });
    await expect(q(`delete from project_containers where id = $1`, [id])).rejects.toMatchObject(violates("projects_container_fk"));
    await expect(q(`delete from clients where id = 'initech'`)).rejects.toMatchObject({ code: "23503" });
  });
});

describe("raw_folders and project_files", () => {
  it("nests eight levels, inside one project, without a loop", async () => {
    let parent: string | null = null;
    for (let depth = 1; depth <= 8; depth += 1) parent = await folder(parent, depth);
    await expect(folder(parent, 9)).rejects.toMatchObject(violates("raw_folders_depth_check", "23514"));

    const a = await folder(null, 1);
    const b = await folder(a, 2);
    await expect(folder(a, 3)).rejects.toMatchObject(violates("raw_folders_parent_fk"));
    await expect(folder(a, 2, { project_id: "p2" })).rejects.toMatchObject(violates("raw_folders_parent_fk"));
    await expect(folder(null, 2)).rejects.toMatchObject(violates("raw_folders_top_check", "23514"));
    await expect(q(`update raw_folders set parent_id = id, depth = 3 where id = $1`, [b])).rejects.toMatchObject(
      violates("raw_folders_parent_fk"),
    );
  });

  it("holds one live name per parent, of 1 to 120 characters", async () => {
    await folder(null, 1, { name: "Day 1" });
    await expect(folder(null, 1, { name: "DAY 1" })).rejects.toMatchObject(violates("raw_folders_live_name_uidx", "23505"));
    await folder(null, 1, { name: "Day 1", project_id: "p2" });
    await expect(folder(null, 1, { name: " " })).rejects.toMatchObject(violates("raw_folders_name_check", "23514"));
    await expect(folder(null, 1, { name: "x".repeat(121) })).rejects.toMatchObject(violates("raw_folders_name_check", "23514"));
    await expect(folder(null, 1, { deleted_at: new Date() })).rejects.toMatchObject(violates("raw_folders_deleted_check", "23514"));
  });

  it("puts a file only in a folder of its own project", async () => {
    const own = await folder(null, 1);
    const other = await folder(null, 1, { project_id: "p2" });
    await file({ raw_folder_id: own });
    await expect(file({ raw_folder_id: other })).rejects.toMatchObject(violates("project_files_ws_raw_folder_fk"));
    await expect(q(`delete from raw_folders where id = $1`, [own])).rejects.toMatchObject(violates("project_files_ws_raw_folder_fk"));
    await expect(file({ deleted_at: new Date() })).rejects.toMatchObject(violates("project_files_deleted_check", "23514"));
  });
});

describe("raw_assignments", () => {
  it("names exactly one target, in its own project, once per person", async () => {
    const own = await folder(null, 1);
    const other = await folder(null, 1, { project_id: "p2" });
    const f = await file();
    await assign({ raw_folder_id: own });
    await assign({ project_file_id: f });
    await expect(assign({ raw_folder_id: own })).rejects.toMatchObject(violates("raw_assignments_folder_member_uidx", "23505"));
    await expect(assign({ project_file_id: f })).rejects.toMatchObject(violates("raw_assignments_file_member_uidx", "23505"));
    await expect(assign({})).rejects.toMatchObject(violates("raw_assignments_target_check", "23514"));
    await expect(assign({ raw_folder_id: own, project_file_id: f })).rejects.toMatchObject(violates("raw_assignments_target_check", "23514"));
    await expect(assign({ raw_folder_id: other })).rejects.toMatchObject(violates("raw_assignments_ws_folder_fk"));
    await expect(assign({ project_file_id: await file(), project_id: "p2" })).rejects.toMatchObject(violates("raw_assignments_ws_file_fk"));
  });

  it("goes with the person and with the item", async () => {
    await insert("users", { id: "u2", name: "Ben", email: "ben@a.test" });
    await insert("workspace_members", { id: "m2", workspace_id: "a", user_id: "u2", role: "editor" });
    const kept = await folder(null, 1);
    const gone = await folder(null, 1);
    await assign({ raw_folder_id: kept, member_id: "m2" });
    await assign({ raw_folder_id: gone });
    await q(`delete from workspace_members where id = 'm2'`);
    await q(`delete from raw_folders where id = $1`, [gone]);
    expect(await q(`select id from raw_assignments where raw_folder_id = any($1)`, [[kept, gone]])).toEqual([]);
  });
});

describe("project_file_media", () => {
  it("is one row per file of the same workspace, with a known status", async () => {
    const f = await file();
    const media = (over: Record<string, unknown> = {}) =>
      insert("project_file_media", { project_file_id: f, workspace_id: "a", ...over });
    await expect(media({ status: "done" })).rejects.toMatchObject(violates("project_file_media_status_check", "23514"));
    await expect(media({ workspace_id: "b" })).rejects.toMatchObject(violates("project_file_media_ws_file_fk"));
    await media();
    await q(`delete from project_files where id = $1`, [f]);
    expect(await q(`select 1 from project_file_media where project_file_id = $1`, [f])).toEqual([]);
  });
});

// Last: these remove what the tests above share.
describe("removing the root", () => {
  it("deletes a project with its nested folders, files and assignments", async () => {
    const top = await folder(null, 1, { project_id: "p2" });
    const child = await folder(top, 2, { project_id: "p2" });
    await file({ project_id: "p2", raw_folder_id: child });
    await assign({ project_id: "p2", raw_folder_id: top });
    await q(`delete from projects where id = 'p2'`);
    expect(await q(`select id from raw_folders where project_id = 'p2'`)).toEqual([]);
  });

  it("deletes a workspace with nested containers and placed projects", async () => {
    const top = await container(null, 1);
    const child = await container(top, 2);
    await q(`update projects set container_id = $1 where id = 'p1'`, [child]);
    await q(`delete from workspaces where id = 'a'`);
    expect(await q(`select id from project_containers where workspace_id = 'a'`)).toEqual([]);
  });
});
