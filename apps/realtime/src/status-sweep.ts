/**
 * Puts each open workspace's status to what the database says now. One that
 * fails does not keep the others open with an old status.
 */
export async function sweepWorkspaces(
  workspaceIds: Iterable<string>,
  apply: (workspaceId: string) => Promise<void>,
  onError: (workspaceId: string, error: unknown) => void,
): Promise<void> {
  for (const id of workspaceIds) {
    try {
      await apply(id);
    } catch (error) {
      onError(id, error);
    }
  }
}
