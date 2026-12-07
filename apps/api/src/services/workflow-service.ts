import {
  asc,
  eq,
  generateId,
  workflowStatuses,
  type Database,
} from "@repo/db";
import { DEFAULT_WORKFLOW_STATUSES } from "@repo/shared";

/**
 * Ensures a workspace has its default workflow statuses seeded.
 * Idempotent: returns existing statuses ordered by `position` if already present.
 */
export async function ensureWorkspaceWorkflowStatuses(
  db: Database,
  workspaceId: string,
) {
  const existing = await db
    .select()
    .from(workflowStatuses)
    .where(eq(workflowStatuses.workspaceId, workspaceId))
    .orderBy(asc(workflowStatuses.position));

  if (existing.length > 0) {
    return existing;
  }

  const rowsToInsert = DEFAULT_WORKFLOW_STATUSES.map((template) => ({
    id: generateId(),
    workspaceId,
    label: template.label,
    systemCategory: template.systemCategory,
    color: template.color,
    position: template.position,
    isDefault: template.isDefault,
  }));

  await db.insert(workflowStatuses).values(rowsToInsert);

  return db
    .select()
    .from(workflowStatuses)
    .where(eq(workflowStatuses.workspaceId, workspaceId))
    .orderBy(asc(workflowStatuses.position));
}
