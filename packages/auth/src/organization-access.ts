import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements } from "better-auth/plugins/organization/access";

export const workspaceStatements = {
  ...defaultStatements,
  project: ["create", "read", "update", "delete"],
  task: ["create", "read", "update", "delete", "approve", "deliver"],
  video: ["upload", "review", "approve", "share"],
  script: ["create", "read", "update", "approve"],
  billing: ["read", "manage"],
  audit: ["read"],
} as const;

export const workspaceAc = createAccessControl(workspaceStatements);

export const agencyOwnerRole = workspaceAc.newRole({
  organization: ["update", "delete"],
  member: ["create", "update", "delete"],
  invitation: ["create", "cancel"],
  team: ["create", "update", "delete"],
  ac: ["create", "read", "update", "delete"],
  project: ["create", "read", "update", "delete"],
  task: ["create", "read", "update", "delete", "approve", "deliver"],
  video: ["upload", "review", "approve", "share"],
  script: ["create", "read", "update", "approve"],
  billing: ["read", "manage"],
  audit: ["read"],
});

export const projectManagerRole = workspaceAc.newRole({
  organization: [],
  member: ["create", "update", "delete"],
  invitation: ["create", "cancel"],
  team: ["create", "update", "delete"],
  ac: ["read"],
  project: ["create", "read", "update", "delete"],
  task: ["create", "read", "update", "delete", "approve", "deliver"],
  video: ["upload", "review", "approve", "share"],
  script: ["create", "read", "update", "approve"],
  billing: ["read"],
  audit: ["read"],
});

export const editorRole = workspaceAc.newRole({
  organization: [],
  member: [],
  invitation: [],
  team: [],
  ac: ["read"],
  project: ["read"],
  task: ["read", "update"],
  video: ["upload", "review"],
  script: ["read"],
  billing: [],
  audit: [],
});

export const scriptwriterRole = workspaceAc.newRole({
  organization: [],
  member: [],
  invitation: [],
  team: [],
  ac: ["read"],
  project: ["read"],
  task: ["read", "update"],
  video: ["review"],
  script: ["create", "read", "update"],
  billing: [],
  audit: [],
});

export const clientReviewerRole = workspaceAc.newRole({
  organization: [],
  member: [],
  invitation: [],
  team: [],
  ac: ["read"],
  project: ["read"],
  task: ["read"],
  video: ["review", "approve"],
  script: ["read"],
  billing: [],
  audit: [],
});

export const workspaceOrganizationRoles = {
  agency_owner: agencyOwnerRole,
  project_manager: projectManagerRole,
  editor: editorRole,
  scriptwriter: scriptwriterRole,
  client_reviewer: clientReviewerRole,
};
