/** Words of the Team page: refusals that mean something else here, and what kinds of people there are. */
import type { EmploymentType, TenantRole } from "@repo/shared";
import { ApiClientError } from "@/lib/api-client";
import { CopyError, errorCopy } from "@/lib/reason-copy";

const BY_CODE: Record<string, string> = {
  INVITATION_NOT_PENDING: "This invitation was already used or withdrawn. Showing the latest.",
  INVITATION_SEND_CONFLICT: "Another invitation was sent to this person at the same moment. Showing the latest.",
  ALREADY_WORKSPACE_MEMBER: "This person is already a member of this workspace.",
  LAST_OWNER_PROTECTED: "A workspace needs at least one owner. Make someone else an owner first.",
  MEMBER_NOT_FOUND: "This person is no longer a member.",
  NOT_CLIENT_REVIEWER: "This person is no longer a client reviewer.",
};

/** Roles that only somebody with `grant_privileged_role` may give, take or invite to. */
const PRIVILEGED: ReadonlySet<TenantRole> = new Set(["agency_owner", "project_manager"]);
export const isPrivileged = (role: TenantRole) => PRIVILEGED.has(role);

export const teamErrorCopy = (error: unknown, fallback: string) =>
  (error instanceof ApiClientError ? BY_CODE[error.code] : undefined) ?? errorCopy(error, fallback);

/** The same for an invitation, whose role may be what was refused. */
export const inviteErrorCopy = (error: unknown, role: TenantRole) =>
  error instanceof ApiClientError && error.status === 403 && error.reason !== "read_only" && isPrivileged(role)
    ? "Only an owner can invite an owner or a project manager."
    : teamErrorCopy(error, "The invitation could not be sent. Try again.");

/** For a `FormDialog`, which shows the words of a `CopyError` as they are. */
export async function withCopy<T>(work: Promise<T>, copy: (error: unknown) => string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw new CopyError(copy(error));
  }
}

export const EMPLOYMENT_LABEL: Record<EmploymentType, string> = {
  in_house: "In-house",
  freelancer: "Freelancer",
  client_contact: "Client contact",
};
/** What there is to choose for someone who works here. */
export const STAFF_EMPLOYMENT = ["in_house", "freelancer"] as const satisfies readonly EmploymentType[];
