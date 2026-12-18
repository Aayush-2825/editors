/**
 * Template database cloning: hash sensitivity, advisory-locked concurrent build,
 * rebuild when missing or when migrations change, and strict drop name guards.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS_FOLDER } from "../src/maintenance.js";
import {
  createTestDatabase,
  dropTestTemplate,
  ensureTemplateDatabase,
  hashMigrationsFolder,
  TEMPLATE_DB_PATTERN,
} from "../src/test-databases.js";

const tempDirs: string[] = [];
const createdTemplates = new Set<string>();

async function copyMigrations(lastIdx: number): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "codec-tpl-migrations-"));
  tempDirs.push(dir);
  await cp(MIGRATIONS_FOLDER, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
    entries: { idx: number }[];
  };
  journal.entries = journal.entries.filter((entry) => entry.idx <= lastIdx);
  await writeFile(journalPath, JSON.stringify(journal, null, 2));
  return dir;
}

afterAll(async () => {
  for (const name of createdTemplates) {
    await dropTestTemplate(name);
  }
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

describe("template database cloning", () => {
  it("hashes migration SQL files and _journal.json deterministically", async () => {
    const dir = await copyMigrations(0);
    const first = await hashMigrationsFolder(dir);
    const second = await hashMigrationsFolder(dir);
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{16}$/);

    const journalPath = path.join(dir, "meta", "_journal.json");
    const journal = await readFile(journalPath, "utf8");
    await writeFile(journalPath, `${journal}\n`);
    expect(await hashMigrationsFolder(dir)).not.toBe(first);
  });

  it("refuses to drop non-template database names or invalid labels", async () => {
    await expect(dropTestTemplate("agency_workspace")).rejects.toThrow(/non-template/);
    await expect(dropTestTemplate("codec_dev")).rejects.toThrow(/non-template/);
    await expect(dropTestTemplate("codec_test_tpl_short")).rejects.toThrow(/non-template/);
    await expect(createTestDatabase("bad-label")).rejects.toThrow(/Invalid test database label/);
  });

  it("builds one template under concurrency, clones in parallel, and rebuilds when missing or changed", async () => {
    const folder = await copyMigrations(0);
    const hashV1 = await hashMigrationsFolder(folder);
    const tplV1 = `codec_test_tpl_${hashV1}`;
    createdTemplates.add(tplV1);
    await dropTestTemplate(tplV1);

    // Concurrent template creation: exactly one worker builds the template.
    const results = await Promise.all(
      Array.from({ length: 6 }, () => ensureTemplateDatabase({ migrationsFolder: folder })),
    );
    expect(results.map((r) => r.name)).toEqual(Array(6).fill(tplV1));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(tplV1).toMatch(TEMPLATE_DB_PATTERN);

    // Concurrent cloning from the built template succeeds for every worker.
    const clones = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        createTestDatabase(`tpl_conc_${i}`, { migrationsFolder: folder }),
      ),
    );
    try {
      for (const db of clones) {
        expect(db.templateName).toBe(tplV1);
        const { rows } = await db.migrator.pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname = 'public'",
        );
        expect(rows[0]!.count).toBeGreaterThan(0);
      }
    } finally {
      await Promise.all(clones.map((db) => db.drop()));
    }

    // Missing template is rebuilt automatically on createTestDatabase.
    await dropTestTemplate(tplV1);
    const rebuilt = await createTestDatabase("tpl_rebuild", { migrationsFolder: folder });
    try {
      expect(rebuilt.templateName).toBe(tplV1);
      const { rows } = await rebuilt.migrator.pool.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname = 'public'",
      );
      expect(rows[0]!.count).toBeGreaterThan(0);
    } finally {
      await rebuilt.drop();
    }

    // Hash change builds a new template with the extra migration applied.
    const markerTable = "template_hash_change_marker";
    const sqlPath = path.join(folder, "0001_marker.sql");
    await writeFile(sqlPath, `CREATE TABLE "${markerTable}" (id text PRIMARY KEY);\n`);
    const journalPath = path.join(folder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
      entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
    };
    journal.entries.push({
      idx: 1,
      version: "7",
      when: Date.now(),
      tag: "0001_marker",
      breakpoints: true,
    });
    await writeFile(journalPath, JSON.stringify(journal, null, 2));

    const hashV2 = await hashMigrationsFolder(folder);
    expect(hashV2).not.toBe(hashV1);
    const tplV2 = `codec_test_tpl_${hashV2}`;
    createdTemplates.add(tplV2);

    const changed = await createTestDatabase("tpl_changed", { migrationsFolder: folder });
    try {
      expect(changed.templateName).toBe(tplV2);
      const { rows } = await changed.migrator.pool.query<{ found: string | null }>(
        "SELECT to_regclass($1) AS found",
        [`public.${markerTable}`],
      );
      expect(rows[0]!.found).toBe(markerTable);
    } finally {
      await changed.drop();
    }
  }, 120_000);
});
