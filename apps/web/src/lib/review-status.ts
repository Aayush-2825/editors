/** Words and tone for a version's review status (DESIGN_SYSTEM 3). */
import type { ReviewStatus } from "@repo/shared";
import type { StatusName } from "@/components/ui/status";

export const REVIEW_STATUS: Record<ReviewStatus, { label: string; tone: StatusName }> = {
  draft: { label: "Draft", tone: "neutral" },
  in_review: { label: "In review", tone: "attention" },
  changes_requested: { label: "Changes requested", tone: "urgent" },
  internal_approved: { label: "Internally approved", tone: "success" },
  approved: { label: "Approved", tone: "success" },
  superseded: { label: "Superseded", tone: "neutral" },
};
