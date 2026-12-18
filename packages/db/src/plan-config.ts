/**
 * Single-statement changes to `workspaces.plan_config`, so two writers cannot
 * overwrite each other's keys with a stale copy. `repo` is the workspace's scope.
 */
import { eq, sql } from "drizzle-orm";
import type { WorkspacePlanConfig } from "@repo/shared";
import type { ScopedRepository } from "./repository/scoped.js";
import { workspaces } from "./schema/index.js";

export async function mergePlanConfig(repo: ScopedRepository, patch: Partial<WorkspacePlanConfig>) {
  await repo
    .update(workspaces)
    .set({
      planConfig: sql`${workspaces.planConfig} || ${JSON.stringify(patch)}::jsonb`,
      updatedAt: new Date(),
    })
    .where(eq(workspaces.id, repo.workspaceId));
}

/** `quota = quota + bytes`, in the database. */
export async function addStorageQuota(repo: ScopedRepository, bytes: number) {
  await repo
    .update(workspaces)
    .set({
      planConfig: sql`jsonb_set(${workspaces.planConfig}, '{storageQuotaBytes}', to_jsonb((${workspaces.planConfig}->>'storageQuotaBytes')::bigint + ${bytes}::bigint))`,
      updatedAt: new Date(),
    })
    .where(eq(workspaces.id, repo.workspaceId));
}
