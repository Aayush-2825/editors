const ROLE_LABEL: Record<string, string> = {
  agency_owner: "Owner",
  project_manager: "Project manager",
  editor: "Editor",
  scriptwriter: "Scriptwriter",
  client_reviewer: "Client reviewer",
};

/** The role of a member in words. */
export const roleLabel = (role: string): string => ROLE_LABEL[role] ?? role.replaceAll("_", " ");
