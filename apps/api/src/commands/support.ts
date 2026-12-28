import { StaleRowError } from "@repo/db";
import { StaleResourceError, type AnyMachine } from "@repo/domain";
import { isWorkspaceWritable, PURGE_AFTER_DAYS, type WorkspaceStatus } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";

/** Who and where, for the audit row a command writes in its transaction. */
export interface AuditSource {
  readonly actorUserId: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

/** What a soft delete writes: the row stays restorable for thirty days, then the worker removes it. */
export function deletion(audit: AuditSource) {
  const deletedAt = new Date();
  return {
    deletedAt,
    deletedById: audit.actorUserId,
    purgeAfter: new Date(deletedAt.getTime() + PURGE_AFTER_DAYS * 24 * 60 * 60 * 1000),
  };
}

export const NOT_DELETED = { deletedAt: null, deletedById: null, purgeAfter: null } as const;

/**
 * Past its thirty days, so the purge may be deleting its files: nothing brings it
 * back. Judge the row as read under the restore's lock, never an earlier read.
 */
export const pastPurge = (purgeAfter: Date | null) => purgeAfter !== null && purgeAfter.getTime() <= Date.now();

/** An item comes back to a live place only (MASTER P3-A2). */
export const restoreConflict = (message: string) => new ApiHttpError(409, "RESTORE_CONFLICT", message);

/**
 * A state command may run when the workspace is writable, or when it is
 * `read_only` and the command is on the §5.7 allowlist (`allowedWhenReadOnly`).
 * A suspended workspace runs nothing.
 */
export function assertWritableFor(
  machine: AnyMachine | null,
  command: string | null,
  workspaceStatus: WorkspaceStatus,
): void {
  if (isWorkspaceWritable(workspaceStatus)) return;
  if (
    workspaceStatus === "read_only" &&
    machine !== null &&
    command !== null &&
    machine.isAllowedWhenReadOnly(command)
  ) {
    return;
  }
  if (workspaceStatus === "suspended") {
    throw new ApiHttpError(403, "WORKSPACE_SUSPENDED", "Workspace is suspended.");
  }
  throw new ApiHttpError(403, "WORKSPACE_READ_ONLY", "Workspace is read-only.");
}

/**
 * §6.6: the caller's copy must be current before any transition is judged, so
 * a client with an old copy gets `STALE_RESOURCE` with the current resource
 * rather than a transition error about a state it has not seen.
 */
export function assertFresh<Row extends { id: string; rowVersion: number }>(
  resource: string,
  row: Row,
  expectedRowVersion: number,
  project: (row: Row) => unknown,
): void {
  if (row.rowVersion === expectedRowVersion) return;
  throw new StaleResourceError({
    resource,
    id: row.id,
    expectedRowVersion,
    current: project(row),
  });
}

/**
 * Runs a versioned update and turns its `StaleRowError` into the domain's
 * `STALE_RESOURCE` (current row projected for the caller), or into the route's
 * 404 when the row is gone.
 */
export async function versioned<Row>(
  resource: string,
  project: (row: Row) => unknown,
  notFound: () => Error,
  update: () => Promise<Row>,
): Promise<Row> {
  try {
    return await update();
  } catch (error) {
    if (!(error instanceof StaleRowError)) throw error;
    if (error.current === null) throw notFound();
    throw new StaleResourceError({
      resource,
      id: error.id,
      expectedRowVersion: error.expectedRowVersion,
      current: project(error.current as Row),
    });
  }
}
