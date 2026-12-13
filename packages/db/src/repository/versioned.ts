import {
  and,
  eq,
  getTableColumns,
  getTableName,
  sql,
  type InferSelectModel,
} from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Queries } from "./queries.js";
import { TenantScopeError } from "./tenancy.js";

/** A stateful table (ARCHITECTURE §6.6): it has `row_version` and `event_seq`. */
export type VersionedTable = PgTable & {
  id: AnyPgColumn;
  rowVersion: AnyPgColumn;
  eventSeq: AnyPgColumn;
};

const MANAGED = ["id", "workspaceId", "rowVersion", "eventSeq"] as const;

/** Columns a versioned update may set: never the key, the tenant or the counters. */
export type VersionedSet<T extends PgTable> = Omit<
  Partial<T["$inferInsert"]>,
  (typeof MANAGED)[number]
>;

export interface VersionedUpdate<T extends PgTable> {
  readonly id: string;
  /** The `row_version` the caller last read. */
  readonly expectedRowVersion: number;
  readonly set: VersionedSet<T>;
}

/** `T` is taken from `table` only (`NoInfer`), so `set` is checked against it. */
export type UpdateVersioned = <T extends VersionedTable>(
  table: T,
  input: VersionedUpdate<NoInfer<T>>,
) => Promise<InferSelectModel<T>>;

/**
 * The row changed (or is gone) since the caller read `expectedRowVersion`.
 * `current` is the row as it is now, read through the same workspace scope,
 * or `null` when the scope has no such row. Commands turn this into the
 * domain's `409 STALE_RESOURCE` (or a 404 when `current` is null), with the
 * current row projected for the caller.
 */
export class StaleRowError<Row = Record<string, unknown>> extends Error {
  readonly table: string;
  readonly id: string;
  readonly expectedRowVersion: number;
  readonly current: Row | null;

  constructor(details: {
    readonly table: string;
    readonly id: string;
    readonly expectedRowVersion: number;
    readonly current: Row | null;
  }) {
    super(
      details.current === null
        ? `${details.table} ${details.id} not found`
        : `${details.table} ${details.id} changed since row version ${details.expectedRowVersion}`,
    );
    this.name = "StaleRowError";
    this.table = details.table;
    this.id = details.id;
    this.expectedRowVersion = details.expectedRowVersion;
    this.current = details.current;
  }
}

function assertVersioned(table: PgTable): asserts table is VersionedTable {
  const columns = getTableColumns(table) as Record<string, unknown>;
  for (const name of ["id", "rowVersion", "eventSeq"]) {
    if (!columns[name]) {
      throw new TenantScopeError(
        `updateVersioned: ${getTableName(table)} has no ${name} column.`,
      );
    }
  }
}

/**
 * `UPDATE … SET …, row_version = row_version + 1, event_seq = event_seq + 1
 * WHERE <scope> AND id = $id AND row_version = $expected RETURNING *`, through
 * the scope's guarded `update`, so the workspace predicate always applies.
 */
export function createUpdateVersioned(queries: Pick<Queries, "select" | "update">): UpdateVersioned {
  return async (table, input) => {
    assertVersioned(table);
    const { id, expectedRowVersion, set } = input;
    if (!Number.isInteger(expectedRowVersion) || expectedRowVersion < 0) {
      throw new TypeError("updateVersioned: expectedRowVersion must be a non-negative integer.");
    }
    for (const key of MANAGED) {
      if (key in set) {
        throw new TenantScopeError(`updateVersioned: ${key} is managed and cannot be set.`);
      }
    }

    const values = {
      ...(set as Record<string, unknown>),
      rowVersion: sql`${table.rowVersion} + 1`,
      eventSeq: sql`${table.eventSeq} + 1`,
    };
    const [updated] = (await queries
      .update(table)
      .set(values as never)
      .where(and(eq(table.id, id), eq(table.rowVersion, expectedRowVersion)))
      .returning()) as InferSelectModel<typeof table>[];
    if (updated) return updated;

    const [current] = (await queries
      .select()
      .from(table as PgTable)
      .where(eq(table.id, id))
      .limit(1)) as InferSelectModel<typeof table>[];
    throw new StaleRowError({
      table: getTableName(table),
      id,
      expectedRowVersion,
      current: current ?? null,
    });
  };
}
