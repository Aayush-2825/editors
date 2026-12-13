import { eq, getTableColumns, getTableName, is, type SQL } from "drizzle-orm";
import { PgTable, type PgColumn } from "drizzle-orm/pg-core";
import { workspaces } from "../schema/tables.js";

export class TenantScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenantScopeError";
  }
}

/**
 * How a table relates to a workspace:
 * - `tenant`: `workspace_id NOT NULL`; only reachable through a scope.
 * - `optional`: nullable `workspace_id`; holds platform rows as well as workspace rows.
 * - `workspace`: the `workspaces` table itself; a scope sees only its own row.
 * - `global`: no `workspace_id` (identity tables).
 */
export type Tenancy = "tenant" | "optional" | "workspace" | "global";

export function assertTable(source: unknown): PgTable {
  if (!is(source, PgTable)) {
    throw new TenantScopeError("Only schema tables can be queried; subqueries and views cannot.");
  }
  return source;
}

function workspaceIdColumn(table: PgTable): PgColumn | undefined {
  return (getTableColumns(table) as Record<string, PgColumn>).workspaceId;
}

export function tenancyOf(table: PgTable): Tenancy {
  if (getTableName(table) === getTableName(workspaces)) return "workspace";
  const column = workspaceIdColumn(table);
  if (!column) return "global";
  return column.notNull ? "tenant" : "optional";
}

/** The predicate that restricts `table` to one workspace; `undefined` for global tables. */
export function tenantPredicate(table: PgTable, workspaceId: string): SQL | undefined {
  // `eq` on the table's own column, so aliased tables stay correct.
  if (tenancyOf(table) === "workspace") {
    return eq((getTableColumns(table) as Record<string, PgColumn>).id!, workspaceId);
  }
  const column = workspaceIdColumn(table);
  return column ? eq(column, workspaceId) : undefined;
}
