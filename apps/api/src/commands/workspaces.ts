import { appendStatusChanged } from "@repo/commands";
import { auditLogs, eq, generateId, workspaces as workspacesTable, type ScopedRepository } from "@repo/db";
import {
  SYSTEM_ACTOR,
  workspaceBillingMachine,
  type Actor,
  type WorkspaceBillingCommand,
  type WorkspaceBillingState,
} from "@repo/domain";
import type { WorkspaceLockSource, WorkspaceStatus } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { assertFresh, versioned, type AuditSource } from "./support.js";

export type WorkspaceRow = typeof workspacesTable.$inferSelect;

const notFound = () => new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
const project = (row: WorkspaceRow) => row;

type ApplyInput = {
  readonly row: WorkspaceRow;
  readonly to: WorkspaceBillingState;
  readonly command: WorkspaceBillingCommand;
  readonly expectedRowVersion: number;
  readonly reason?: string;
  /** Recorded when the move lands in `read_only`. */
  readonly lockSource: WorkspaceLockSource;
  readonly audit: AuditSource & { readonly action?: string; readonly metadata?: Record<string, unknown> };
};

async function apply(tx: ScopedRepository, input: ApplyInput): Promise<WorkspaceRow> {
  const updated = await versioned("workspace", project, notFound, () =>
    tx.updateVersioned(workspacesTable, {
      id: input.row.id,
      expectedRowVersion: input.expectedRowVersion,
      set: {
        status: input.to,
        lockSource: input.to === "read_only" ? input.lockSource : null,
        updatedAt: new Date(),
      },
    }),
  );
  await tx.insert(auditLogs).values({
    id: generateId(),
    actorUserId: input.audit.actorUserId,
    action: input.audit.action ?? "workspace.status_updated",
    targetType: "workspace",
    targetId: input.row.id,
    ipAddress: input.audit.ipAddress ?? null,
    userAgent: input.audit.userAgent ?? null,
    metadata: {
      previousStatus: input.row.status,
      nextStatus: input.to,
      command: input.command,
      reason: input.reason ?? null,
      ...input.audit.metadata,
    },
  });
  return updated;
}

/** Locked `FOR NO KEY UPDATE` (§6.6): inserts below the workspace, which hold it `FOR KEY SHARE`, go on meanwhile. */
async function loadWorkspace(tx: ScopedRepository, lock: boolean): Promise<WorkspaceRow> {
  const query = tx.select().from(workspacesTable).where(eq(workspacesTable.id, tx.workspaceId)).limit(1);
  const [row] = lock ? await query.for("no key update") : await query;
  if (!row) throw notFound();
  return row;
}

export interface SetBillingStatusInput {
  readonly to: WorkspaceStatus;
  readonly expectedRowVersion: number;
  readonly actor: Actor;
  /** Required by `admin_lock`; audited for every change. */
  readonly reason?: string;
  readonly audit: AuditSource;
}

/**
 * `workspaces.setBillingStatus` (§4.4, F11): one legal billing move to the
 * named status, through `workspaceBillingMachine.transitionTo`. The platform
 * console reaches `read_only` from `active` in one step only through
 * `admin_lock` (reason required). Audited in the same transaction.
 * `repo` is the workspace's own scope (`systemScope` for the console).
 */
export async function setBillingStatus(
  repo: ScopedRepository,
  input: SetBillingStatusInput,
): Promise<WorkspaceRow> {
  return repo.transaction(async (tx) => {
    const row = await loadWorkspace(tx, false);
    assertFresh("workspace", row, input.expectedRowVersion, project);
    const result = workspaceBillingMachine.transitionTo({
      from: row.status,
      to: input.to,
      actor: input.actor,
      context: { status: row.status, reason: input.reason, lockSource: row.lockSource },
    });
    const updated = await apply(tx, {
      row,
      to: result.to,
      command: result.command,
      expectedRowVersion: input.expectedRowVersion,
      reason: input.reason,
      lockSource: "admin",
      audit: input.audit,
    });
    await appendStatusChanged(tx, row.status, updated);
    return updated;
  });
}

/**
 * System billing moves named by command (webhook, grace check): each step
 * reads the locked row, is judged by the machine as the system actor, and is
 * versioned and audited, all in one transaction. Returns the final row.
 */
export async function runSystemBillingCommands(
  repo: ScopedRepository,
  commands: (row: WorkspaceRow) => readonly WorkspaceBillingCommand[],
  audit: AuditSource & { readonly action?: string; readonly metadata?: Record<string, unknown> },
): Promise<{ before: WorkspaceRow; after: WorkspaceRow }> {
  return repo.transaction(async (tx) => {
    const before = await loadWorkspace(tx, true);
    let row = before;
    for (const command of commands(before)) {
      const result = workspaceBillingMachine.transition({
        from: row.status,
        command,
        actor: SYSTEM_ACTOR,
        context: { lockSource: row.lockSource },
      });
      row = await apply(tx, {
        row,
        to: result.to,
        command: result.command,
        expectedRowVersion: row.rowVersion,
        lockSource: "overdue",
        audit,
      });
    }
    await appendStatusChanged(tx, before.status, row);
    return { before, after: row };
  });
}

export const workspaces = { setBillingStatus, runSystemBillingCommands };
