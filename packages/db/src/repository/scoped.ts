import { getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Database as RawDatabase } from "../client.js";
import { rawDatabase, type Database } from "../handle.js";
import { nextDocumentNumber, type DocumentSeries } from "./document-numbers.js";
import { containerQueries, type ContainerQueries } from "./containers.js";
import { rawQueries, type RawQueries } from "./raw.js";
import { storeProjectAccessRequest, type StoreProjectAccessRequest } from "./project-access.js";
import { storageUsage, type StorageUsage } from "./storage-usage.js";
import { createQueries, type Executor, type Queries, type ScopePolicy } from "./queries.js";
import { tenancyOf, tenantPredicate, TenantScopeError } from "./tenancy.js";
import { createUpdateVersioned, type UpdateVersioned } from "./versioned.js";

export interface ScopeContext {
  workspaceId: string;
}

export interface ScopedRepository extends Queries {
  readonly workspaceId: string;
  /**
   * State change with optimistic locking (§6.6): bumps `row_version` and
   * `event_seq`, or throws `StaleRowError` when the row is not at
   * `expectedRowVersion` in this workspace.
   */
  updateVersioned: UpdateVersioned;
  /** See `storeProjectAccessRequest`; scoped to this workspace. */
  storeProjectAccessRequest: (input: StoreProjectAccessRequest) => Promise<boolean>;
  /** What this workspace stores (B7-PLAN §5.4): the one number every reader shows. Sees the transaction it runs in. */
  storageUsage: () => Promise<StorageUsage>;
  /** The next invoice or receipt number. Take it last: every payment on the platform queues for this row. */
  nextDocumentNumber: (series: DocumentSeries) => Promise<string>;
  /** Tree A: containers and what lies below them. Sees the transaction it runs in. */
  readonly containers: ContainerQueries;
  /** Tree B: raw folders and files. Sees the transaction it runs in. */
  readonly raw: RawQueries;
  /** Runs `work` in one transaction with the same workspace scope. */
  transaction: <T>(work: (tx: ScopedRepository) => Promise<T>) => Promise<T>;
}

function scopePolicy(workspaceId: string): ScopePolicy {
  const assertWorkspaceId = (table: PgTable, row: Record<string, unknown>) => {
    if (row.workspaceId !== undefined && row.workspaceId !== workspaceId) {
      throw new TenantScopeError(
        `Refusing to write ${getTableName(table)}.workspace_id outside the current workspace.`,
      );
    }
  };

  return {
    assertTarget: (table, operation) => {
      const tenancy = tenancyOf(table);
      const allowed =
        tenancy === "tenant" ||
        tenancy === "optional" ||
        (tenancy === "workspace" && (operation === "select" || operation === "update"));
      if (!allowed) {
        throw new TenantScopeError(
          `${operation} on ${getTableName(table)} is not available in a workspace scope.`,
        );
      }
    },
    // Global tables (e.g. users) may be joined: rows are reached through a scoped row.
    assertJoin: () => {},
    predicate: (table) => tenantPredicate(table, workspaceId),
    insertRow: (table, row) => {
      assertWorkspaceId(table, row);
      return { ...row, workspaceId };
    },
    assertUpdate: (table, set) => {
      assertWorkspaceId(table, set);
      if (tenancyOf(table) === "workspace" && set.id !== undefined && set.id !== workspaceId) {
        throw new TenantScopeError("Refusing to change a workspace id.");
      }
    },
  };
}

function buildScope(
  executor: Executor & Pick<RawDatabase, "transaction" | "execute">,
  workspaceId: string,
): ScopedRepository {
  const queries = createQueries(executor, scopePolicy(workspaceId));
  return {
    workspaceId,
    ...queries,
    updateVersioned: createUpdateVersioned(queries),
    storeProjectAccessRequest: (input) => storeProjectAccessRequest(executor, workspaceId, input),
    storageUsage: () => storageUsage(executor, workspaceId),
    nextDocumentNumber: (series) => nextDocumentNumber(executor, series),
    containers: containerQueries(executor, workspaceId),
    raw: rawQueries(executor, workspaceId),
    transaction: (work) => executor.transaction((tx) => work(buildScope(tx, workspaceId))),
  };
}

function requireText(value: string, name: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TenantScopeError(`${name} is required.`);
  }
  return value;
}

/** Workspace-scoped data access (ARCHITECTURE §5.3). */
export function createRepository(handle: Database) {
  const db = rawDatabase(handle);
  return {
    /** For requests: the workspace comes from the verified tenant context. */
    scoped: (ctx: ScopeContext): ScopedRepository =>
      buildScope(db, requireText(ctx.workspaceId, "workspaceId")),
    /** For workers and scripts: an explicit tenant and why it is being used. */
    systemScope: (workspaceId: string, reason: string): ScopedRepository => {
      requireText(reason, "reason");
      return buildScope(db, requireText(workspaceId, "workspaceId"));
    },
  };
}
