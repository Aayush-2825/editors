export function canWriteWorkspaceRealtime(status: string | null | undefined): boolean {
  return status === "active";
}
