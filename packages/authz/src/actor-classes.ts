import { userActor, type UserActor, type UserActorClass } from "@repo/domain";
import type { Actor } from "./actor.js";
import type { ReviewRequestFacts, ReviewerSeat, TaskFacts } from "./policy-context.js";

/** The classes a platform admin holds in the platform console (F11). */
export const PLATFORM_CONSOLE_CLASSES: readonly UserActorClass[] = Object.freeze<UserActorClass[]>([
  "platform_admin",
]);

/** The rows that decide which `@repo/domain` actor classes a caller holds. */
export interface ClassSubject {
  readonly task?: TaskFacts | null;
  readonly request?: ReviewRequestFacts | null;
  /** The editor a payout request belongs to. */
  readonly payoutRequesterId?: string | null;
}

/**
 * Which `@repo/domain` actor classes (§4) the caller holds for one resource:
 * - `agency_owner` → `owner`, `project_manager` → `pm`;
 * - the task's assignee → `assignee`;
 * - the review request's `requested_by`, or the payout's editor → `requester`;
 * - an eligible (`pending`) seat on that open request → `reviewer`.
 *
 * Platform admins hold none: no tenant transition accepts them (D17). Their
 * console (F11) uses its own entry point, not this function.
 */
export function actorClassesFor(actor: Actor, subject: ClassSubject = {}): UserActorClass[] {
  const classes: UserActorClass[] = [];
  if (actor.kind === "member") {
    if (actor.role === "agency_owner") classes.push("owner");
    if (actor.role === "project_manager") classes.push("pm");
  }
  const userId = actor.kind === "member" || actor.kind === "client" ? actor.userId : null;
  if (userId !== null) {
    if (subject.task?.assigneeId === userId) classes.push("assignee");
    if (subject.request?.requestedBy === userId || subject.payoutRequesterId === userId) {
      classes.push("requester");
    }
  }
  if (subject.request) {
    const seat = findSeat(actor, subject.request);
    if (subject.request.status === "open" && seat?.state === "pending") classes.push("reviewer");
  }
  return classes;
}

/** The domain actor for a user command, or `null` for callers with no user identity. */
export function domainActorFor(actor: Actor, subject: ClassSubject = {}): UserActor | null {
  if (actor.kind === "member" || actor.kind === "client") {
    return userActor(actor.userId, actorClassesFor(actor, subject));
  }
  if (actor.kind === "guest") return userActor(actor.guestId, actorClassesFor(actor, subject));
  return null;
}

/**
 * The caller's seat on a request: by user id for members and clients, by
 * email for guests (case-insensitive; stored lowercase). Whether a guest's
 * email is verified is checked by the caller (D10).
 */
export function findSeat(actor: Actor, request: ReviewRequestFacts): ReviewerSeat | undefined {
  if (actor.kind === "member" || actor.kind === "client") {
    return request.reviewers.find((seat) => seat.userId === actor.userId);
  }
  if (actor.kind === "guest") {
    const email = actor.email.toLowerCase();
    return request.reviewers.find((seat) => seat.guestEmail === email);
  }
  return undefined;
}
