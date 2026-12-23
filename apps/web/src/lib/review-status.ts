/** Words and tone for a version's review status (DESIGN_SYSTEM 3). */
import type { ReviewStageValue, ReviewStatus } from "@repo/shared";
import type { StatusName } from "@/components/ui/status";
import type { ClientReviewStatus } from "@/lib/api-client";

export const REVIEW_STATUS: Record<ReviewStatus, { label: string; tone: StatusName }> = {
  draft: { label: "Draft", tone: "neutral" },
  in_review: { label: "In review", tone: "attention" },
  changes_requested: { label: "Changes requested", tone: "urgent" },
  internal_approved: { label: "Internally approved", tone: "success" },
  approved: { label: "Approved", tone: "success" },
  superseded: { label: "Superseded", tone: "neutral" },
};

/** Whom an open review waits for: "In review · Client". */
export const STAGE_LABEL: Record<ReviewStageValue, string> = { internal: "Team", client: "Client" };

/** The same, as clients and guests may know it. */
export const CLIENT_REVIEW_STATUS: Record<ClientReviewStatus, { label: string; tone: StatusName }> = {
  in_preparation: { label: "In preparation", tone: "neutral" },
  awaiting_review: { label: "In review", tone: "attention" },
  changes_requested: { label: "Changes requested", tone: "urgent" },
  approved: { label: "Approved", tone: "success" },
  delivered: { label: "Delivered", tone: "success" },
};

export const WAITING_FOR_YOU = { label: "Waiting for your review", tone: "attention" } as const;
