import { isWorkspaceWritable, WORKSPACE_STATUSES, type WorkspaceStatus } from "@repo/shared";

/** Realtime writes follow the workspace write rule: `active` and `past_due`. */
export function canWriteWorkspaceRealtime(status: string | null | undefined): boolean {
  if (!status || !(WORKSPACE_STATUSES as readonly string[]).includes(status)) return false;
  return isWorkspaceWritable(status as WorkspaceStatus);
}
