const EMPLOYMENT_LABELS: Record<string, string> = {
  full_time: "Full-time",
  in_house: "In-house",
  freelancer: "Freelancer",
  contractor: "Contractor",
  client: "Client",
};

const ROLE_LABELS: Record<string, string> = {
  platform_admin: "Platform Admin",
  agency_owner: "Agency Owner",
  project_manager: "Project Manager",
  editor: "Editor",
  scriptwriter: "Scriptwriter",
  client_reviewer: "Client Reviewer",
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
  "member.invited": "Invited a member",
  "member.joined": "Joined the studio",
  "member.role_updated": "Updated a member role",
  "member.removed": "Removed a member",
  "member.client_access_updated": "Updated reviewer project scope",
  "client.created": "Added a client",
  "invitation.created": "Sent an invitation",
  "invitation.accepted": "Accepted an invitation",
  "invitation.revoked": "Revoked an invitation",
  "invitation.canceled": "Revoked an invitation",
  "workspace.created": "Created studio",
  "workspace.status_updated": "Updated studio status",
  "workspace.settings_updated": "Updated studio settings",
  "auth.signed_in": "Signed in",
  "auth.signed_out": "Signed out",
  "auth.password_reset": "Reset password",
  "auth.two_factor_enabled": "Enabled two-factor auth",
  "auth.two_factor_disabled": "Disabled two-factor auth",
};

function humanizeFallback(raw: string): string {
  const cleaned = raw.replace(/[._-]+/g, " ").trim();
  if (!cleaned) return "Activity";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function formatEmploymentLabel(value: string | null | undefined): string {
  if (!value) return "Member";
  return EMPLOYMENT_LABELS[value] ?? humanizeFallback(value);
}

export function formatRoleLabel(role: string | null | undefined): string {
  if (!role) return "Member";
  return ROLE_LABELS[role] ?? humanizeFallback(role);
}

export function formatAuditActionLabel(action: string | null | undefined): string {
  if (!action) return "Activity";
  return AUDIT_ACTION_LABELS[action] ?? humanizeFallback(action);
}
