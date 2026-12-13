/**
 * Escape hatch for tables that are not owned by one workspace (§5.3). Import as
 * `@repo/db/global`, from the auth and platform modules only.
 */
import { getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Database } from "../client.js";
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

function build(executor: Executor & Pick<Database, "transaction">): GlobalRepository {
  return {
    ...createQueries(executor, globalPolicy),
    transaction: (work) => executor.transaction((tx) => work(build(tx))),
  };
}

export function createGlobalRepo(db: Database): GlobalRepository {
  return build(db);
}
