const ROLE_LABEL: Record<string, string> = {
  agency_owner: "Owner",
  project_manager: "Project manager",
  editor: "Editor",
  scriptwriter: "Scriptwriter",
};

/** The role of a team member in words. */
export const roleLabel = (role: string): string => ROLE_LABEL[role] ?? role.replaceAll("_", " ");
