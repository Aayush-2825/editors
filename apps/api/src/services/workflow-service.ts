import {
  asc,
  eq,
  generateId,
  workflowStatuses,
  type ScopedRepository,
} from "@repo/db";
import { DEFAULT_WORKFLOW_STATUSES } from "@repo/shared";

/**
 * Ensures a workspace has its default workflow statuses seeded.
 * Idempotent: returns existing statuses ordered by `position` if already present.
 */
export async function ensureWorkspaceWorkflowStatuses(
  repo: ScopedRepository,
) {
  const existing = await repo
    .select()
    .from(workflowStatuses)
    .where(eq(workflowStatuses.workspaceId, repo.workspaceId))
    .orderBy(asc(workflowStatuses.position));

  if (existing.length > 0) {
    return existing;
  }

  const rowsToInsert = DEFAULT_WORKFLOW_STATUSES.map((template) => ({
    id: generateId(),
    workspaceId: repo.workspaceId,
    label: template.label,
    systemCategory: template.systemCategory,
    color: template.color,
    position: template.position,
    isDefault: template.isDefault,
  }));

  await repo.insert(workflowStatuses).values(rowsToInsert);

  return repo
    .select()
    .from(workflowStatuses)
    .where(eq(workflowStatuses.workspaceId, repo.workspaceId))
    .orderBy(asc(workflowStatuses.position));
}
