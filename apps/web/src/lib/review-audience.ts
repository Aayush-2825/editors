/**
 * The audience last chosen for a note. Another version of a deliverable is
 * another page, so the choice is kept in memory, for one user in one workspace
 * on one deliverable. Anything else starts at Team, and so does any session
 * boundary.
 */
import { onSessionBoundary } from "./session-boundary";
export type Audience = "internal" | "client";

let remembered: { scope: string; deliverableId: string; audience: Audience } | null = null;

const matches = (scope: string | undefined, deliverableId: string) =>
  remembered !== null && remembered.scope === scope && remembered.deliverableId === deliverableId;

export function recallAudience(scope: string | undefined, deliverableId: string): Audience {
  return matches(scope, deliverableId) ? remembered!.audience : "internal";
}

export function rememberAudience(scope: string | undefined, deliverableId: string, audience: Audience): void {
  remembered = scope === undefined ? null : { scope, deliverableId, audience };
}

/** Looking at anything else forgets the choice. */
export function keepAudienceOnlyFor(scope: string | undefined, deliverableId: string): void {
  if (!matches(scope, deliverableId)) remembered = null;
}

export function forgetAudience(): void {
  remembered = null;
}

onSessionBoundary(forgetAudience);
