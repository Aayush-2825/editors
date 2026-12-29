import { invoiceMachine, paymentAttemptMachine } from "./invoice.js";
import { notificationMachine } from "./notification.js";
import { payoutRequestMachine } from "./payout-request.js";
import { reviewRequestMachine } from "./review-request.js";
import { shareLinkMachine } from "./share-link.js";
import { taskMachine } from "./task.js";
import { versionProcessingMachine } from "./version-processing.js";
import { versionReviewMachine } from "./version-review.js";
import { workspaceBillingMachine } from "./workspace-billing.js";

export * from "./invoice.js";
export * from "./notification.js";
export * from "./payout-request.js";
export * from "./review-completion.js";
export * from "./review-request.js";
export * from "./share-link.js";
export * from "./task.js";
export * from "./version-processing.js";
export * from "./version-review.js";
export * from "./workspace-billing.js";

/** Every machine in §4, for the generated tests and `allowedActions`. */
export const MACHINES = {
  versionProcessing: versionProcessingMachine,
  versionReview: versionReviewMachine,
  reviewRequest: reviewRequestMachine,
  task: taskMachine,
  shareLink: shareLinkMachine,
  notification: notificationMachine,
  payoutRequest: payoutRequestMachine,
  workspaceBilling: workspaceBillingMachine,
  invoice: invoiceMachine,
  paymentAttempt: paymentAttemptMachine,
} as const;
