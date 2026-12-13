import { and, sql, type InferInsertModel, type SQL } from "drizzle-orm";
import type { PgInsertBuilder, PgTable } from "drizzle-orm/pg-core";
import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { Database } from "../client.js";
import { guardBuilder } from "./guard.js";
import { assertTable, TenantScopeError } from "./tenancy.js";

export type Executor = Pick<Database, "select" | "selectDistinct" | "insert" | "update" | "delete">;

/** What a repository allows and which predicate it forces onto each table. */
export interface ScopePolicy {
  /** Throws if `table` may not be the target of a query. */
  assertTarget: (table: PgTable, operation: "select" | "insert" | "update" | "delete") => void;
  /** Throws if `table` may not be joined. */
  assertJoin: (table: PgTable) => void;
  predicate: (table: PgTable) => SQL | undefined;
  /** Returns the row to write; throws if it names a workspace outside the scope. */
  insertRow: (table: PgTable, row: Record<string, unknown>) => Record<string, unknown>;
  assertUpdate: (table: PgTable, set: Record<string, unknown>) => void;
}

/** Insert values for a scoped table: `workspaceId` is filled in by the scope. */
export type ScopedInsert<T extends PgTable> =
  InferInsertModel<T> extends infer Row
    ? Row extends { workspaceId?: unknown }
      ? Omit<Row, "workspaceId"> & { workspaceId?: Row["workspaceId"] }
      : Row
    : never;

export interface Queries {
  select: Database["select"];
  selectDistinct: Database["selectDistinct"];
  insert: <T extends PgTable>(
    table: T,
  ) => {
    values: (
      rows: ScopedInsert<T> | ScopedInsert<T>[],
    ) => ReturnType<PgInsertBuilder<T, NodePgQueryResultHKT>["values"]>;
  };
  update: Database["update"];
  delete: Database["delete"];
}

type AnyBuilder = Record<string, (...args: unknown[]) => unknown>;

const forbidden = (method: string) => () => {
  throw new TenantScopeError(`${method}() is not available on a repository query.`);
};

/**
 * Every caller condition passes through here before it is combined with the
 * workspace filter. The parentheses stop a raw `x or y` from binding looser than
 * that filter: drizzle's `and()` does not add them around its operands.
 */
function callerCondition(condition: unknown): SQL | undefined {
  if (typeof condition === "function") {
    throw new TenantScopeError("Callback predicates are not supported; pass an expression.");
  }
  return condition === undefined ? undefined : sql`(${condition as SQL})`;
}

function guardSelect(builder: AnyBuilder, table: PgTable, policy: ScopePolicy): AnyBuilder {
  const base = policy.predicate(table);
  builder.where!(base);

  const join = (method: "innerJoin" | "leftJoin") => (source: unknown, on: unknown) => {
    const joined = assertTable(source);
    policy.assertJoin(joined);
    // In ON, not WHERE, so a left join keeps unmatched base rows.
    return builder[method]!(source, and(callerCondition(on), policy.predicate(joined)));
  };

  return guardBuilder(builder, {
    where: (condition: unknown) => builder.where!(and(base, callerCondition(condition))),
    innerJoin: join("innerJoin"),
    leftJoin: join("leftJoin"),
    rightJoin: forbidden("rightJoin"),
    fullJoin: forbidden("fullJoin"),
    crossJoin: forbidden("crossJoin"),
    innerJoinLateral: forbidden("innerJoinLateral"),
    leftJoinLateral: forbidden("leftJoinLateral"),
    crossJoinLateral: forbidden("crossJoinLateral"),
    union: forbidden("union"),
    unionAll: forbidden("unionAll"),
    intersect: forbidden("intersect"),
    intersectAll: forbidden("intersectAll"),
    except: forbidden("except"),
    exceptAll: forbidden("exceptAll"),
  });
}

function guardFiltered(builder: AnyBuilder, table: PgTable, policy: ScopePolicy): AnyBuilder {
  const base = policy.predicate(table);
  builder.where!(base);
  return guardBuilder(builder, {
    where: (condition: unknown) => builder.where!(and(base, callerCondition(condition))),
    from: forbidden("from"),
    innerJoin: forbidden("innerJoin"),
    leftJoin: forbidden("leftJoin"),
    rightJoin: forbidden("rightJoin"),
    fullJoin: forbidden("fullJoin"),
  });
}

function guardInsert(builder: AnyBuilder, table: PgTable, policy: ScopePolicy): AnyBuilder {
  return guardBuilder(builder, {
    // A conflicting row may belong to another workspace, so the update is filtered too.
    onConflictDoUpdate: (config: {
      set: Record<string, unknown>;
      setWhere?: SQL;
      where?: SQL;
    }) => {
      if (config.where) {
        throw new TenantScopeError("onConflictDoUpdate: use setWhere or targetWhere, not where.");
      }
      policy.assertUpdate(table, config.set);
      return builder.onConflictDoUpdate!({
        ...config,
        setWhere: and(policy.predicate(table), callerCondition(config.setWhere)),
      });
    },
  });
}

export function createQueries(executor: Executor, policy: ScopePolicy): Queries {
  const select = (method: "select" | "selectDistinct") => (fields?: unknown) => ({
    from: (source: unknown) => {
      const table = assertTable(source);
      policy.assertTarget(table, "select");
      const builder = (executor[method] as (f?: unknown) => { from: (t: PgTable) => unknown })(
        fields,
      ).from(table) as AnyBuilder;
      return guardSelect(builder, table, policy);
    },
  });

  const insert = (table: PgTable) => ({
    values: (rows: Record<string, unknown> | Record<string, unknown>[]) => {
      policy.assertTarget(table, "insert");
      const scopedRows = Array.isArray(rows)
        ? rows.map((row) => policy.insertRow(table, row))
        : policy.insertRow(table, rows);
      const builder = executor.insert(table).values(scopedRows as never) as unknown as AnyBuilder;
      return guardInsert(builder, table, policy);
    },
  });

  const update = (table: PgTable) => ({
    set: (values: Record<string, unknown>) => {
      policy.assertTarget(table, "update");
      policy.assertUpdate(table, values);
      const builder = executor.update(table).set(values as never) as unknown as AnyBuilder;
      return guardFiltered(builder, table, policy);
    },
  });

  const remove = (table: PgTable) => {
    policy.assertTarget(table, "delete");
    return guardFiltered(executor.delete(table) as unknown as AnyBuilder, table, policy);
  };

  return {
    select: select("select") as unknown as Database["select"],
    selectDistinct: select("selectDistinct") as unknown as Database["selectDistinct"],
    insert: insert as unknown as Queries["insert"],
    update: update as unknown as Database["update"],
    delete: remove as unknown as Database["delete"],
  };
}
