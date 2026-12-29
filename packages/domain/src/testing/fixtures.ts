import { SYSTEM_ACTOR, USER_ACTOR_CLASSES, userActor, type Actor, type ActorClass } from "../actors.js";
import type { PayoutContext } from "../machines/payout-request.js";
import type { TaskContext } from "../machines/task.js";
import type { VersionReviewContext } from "../machines/version-review.js";
import type { MACHINES } from "../machines/index.js";

/** One actor per class: the system, and a user holding exactly that class. */
export const ACTORS: readonly { readonly actorClass: ActorClass; readonly actor: Actor }[] = [
  { actorClass: "system", actor: SYSTEM_ACTOR },
  ...USER_ACTOR_CLASSES.map((actorClass) => ({
    actorClass,
    actor: userActor(`user-${actorClass}`, [actorClass]),
  })),
];

const versionReview: VersionReviewContext = {
  processingStatus: "ready",
  requireInternalReview: false,
  isFinal: true,
  stage: "client",
  statusBefore: "draft",
};

const task: TaskContext = { otherOpenRequests: 0, reason: "Client asked for a recut" };

/** The owner settles someone else's request. */
const payoutRequest: PayoutContext = {
  requesterId: "user-requester",
  ownerUserIds: ["user-owner"],
};

/**
 * Context the generated matrix passes to every command. It satisfies most
 * guards; the rest are covered by each machine's own tests.
 */
export const MATRIX_CONTEXT: { readonly [K in keyof typeof MACHINES]: unknown } = {
  versionProcessing: undefined,
  versionReview,
  reviewRequest: undefined,
  task,
  shareLink: undefined,
  notification: undefined,
  payoutRequest,
  invoice: undefined,
  paymentAttempt: undefined,
  workspaceBilling: { reason: "Chargeback under review" },
};
