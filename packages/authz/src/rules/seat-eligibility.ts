import type { ReviewStageValue } from "@repo/shared";
import { isManager, type Actor } from "../actor.js";

export interface SeatEligibilityInput {
  /** The seat holder as loaded now; `null` when they no longer have access. */
  readonly actor: Actor | null;
  /** Projects the holder is granted (clients); unused for managers. */
  readonly grantedProjectIds: ReadonlySet<string> | null;
  readonly stage: ReviewStageValue;
  readonly projectId: string;
  /** `projects.client_id`: a client actor's own client must match it (§5.4). */
  readonly projectClientId: string | null;
  /** Who uploaded or published the version: never a decider (§5.5 #1). Null once their account is gone. */
  readonly uploadedBy: string | null;
}

/**
 * §4.2, §5.8: can this user seat still decide? Internal stage: an owner or PM
 * who is not the uploader. Client stage: a client with a grant on the
 * project. Everyone else, and anyone removed, is ineligible. Guest seats are
 * not judged here: member changes never touch them.
 */
export function seatEligible(input: SeatEligibilityInput): boolean {
  const { actor } = input;
  if (!actor) return false;
  if (actor.kind === "member") {
    return input.stage === "internal" && isManager(actor) && actor.userId !== input.uploadedBy;
  }
  if (actor.kind === "client") {
    return (
      input.stage === "client" &&
      input.projectClientId !== null &&
      input.projectClientId === actor.clientId &&
      actor.userId !== input.uploadedBy &&
      (input.grantedProjectIds?.has(input.projectId) ?? false)
    );
  }
  return false;
}
