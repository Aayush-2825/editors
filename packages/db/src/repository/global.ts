/**
 * Escape hatch for tables that are not owned by one workspace (§5.3). Import as
 * `@repo/db/global`, from the auth and platform modules only.
 */
import { getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Database as RawDatabase } from "../client.js";
import { rawDatabase, type Database } from "../handle.js";
import { workspaces } from "../schema/tables.js";
import { createRepository, type ScopedRepository } from "./scoped.js";
import { createQueries, type Executor, type Queries, type ScopePolicy } from "./queries.js";
import { tenancyOf, TenantScopeError } from "./tenancy.js";

export interface GlobalRepository extends Queries {
  transaction: <T>(work: (tx: GlobalRepository) => Promise<T>) => Promise<T>;
}

const assertNotTenant = (table: PgTable) => {
  if (tenancyOf(table) === "tenant") {
    throw new TenantScopeError(
      `${getTableName(table)} belongs to a workspace; use scoped() or systemScope().`,
    );
  }
};

const globalPolicy: ScopePolicy = {
  assertTarget: assertNotTenant,
  assertJoin: assertNotTenant,
  predicate: () => undefined,
  insertRow: (_table, row) => row,
  assertUpdate: () => {},
};

function build(executor: Executor & Pick<RawDatabase, "transaction">): GlobalRepository {
  return {
    ...createQueries(executor, globalPolicy),
    transaction: (work) => executor.transaction((tx) => work(build(tx))),
  };
}

export function createGlobalRepo(db: Database): GlobalRepository {
  return build(rawDatabase(db));
}

/**
 * Creates a workspace and, in the same transaction, the first rows inside it.
 * The one case a scope cannot cover: its workspace does not exist yet.
 */
export function provisionWorkspace<T>(
  db: Database,
  workspace: typeof workspaces.$inferInsert,
  work: (tx: ScopedRepository, created: typeof workspaces.$inferSelect) => Promise<T>,
): Promise<T> {
  return rawDatabase(db).transaction(async (tx) => {
    const [created] = await tx.insert(workspaces).values(workspace).returning();
    const scope = createRepository(tx as unknown as Database).systemScope(
      created!.id,
      "provision workspace",
    );
    return work(scope, created!);
  });
}
