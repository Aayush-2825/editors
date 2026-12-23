import type { StaffReviewerView } from "@repo/shared";
import { StatusLabel } from "@/components/ui/status-label";
import type { StatusName } from "@/components/ui/status";
import { dueText } from "@/lib/hierarchy";

const SEAT: Record<StaffReviewerView["state"], { label: string; tone: StatusName }> = {
  pending: { label: "Waiting", tone: "neutral" },
  approved: { label: "Approved", tone: "success" },
  changes_requested: { label: "Asked for changes", tone: "urgent" },
  ineligible: { label: "Can no longer review", tone: "neutral" },
};

export interface RequestStripProps {
  request: { message: string | null; dueAt: string | null; requestedBy: { name: string } | null };
  /** Staff only: who was asked, and what each has said. */
  seats?: readonly StaffReviewerView[];
}

/** The open review, under the decision bar: who asked, until when, with which words, and whom. */
export function RequestStrip({ request, seats }: RequestStripProps) {
  const facts = [request.requestedBy ? `Asked by ${request.requestedBy.name}` : null, dueText(request.dueAt)].filter(Boolean);
  if (facts.length === 0 && !request.message && !seats?.length) return null;
  return (
    <div className="flex flex-col gap-2 border-t border-subtle pt-3 text-body-sm">
      {facts.length ? <p className="text-fg-secondary">{facts.join(" · ")}</p> : null}
      {request.message ? <p className="max-w-prose whitespace-pre-wrap text-fg-primary">{request.message}</p> : null}
      {seats?.length ? (
        <ul aria-label="Reviewers" className="flex flex-wrap gap-x-4 gap-y-1">
          {seats.map((seat) => (
            <li key={seat.id} className="flex items-center gap-2">
              <span className="text-fg-primary">{seat.name}</span>
              <StatusLabel status={SEAT[seat.state].tone} label={SEAT[seat.state].label} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
