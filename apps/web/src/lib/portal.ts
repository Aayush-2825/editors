/** A client's videos, as every part of the portal sees them. */
import type { ClientDeliverableRow, ClientVersionRow } from "@/lib/api-client";

export interface PortalVideo {
  id: string;
  deliverable: ClientDeliverableRow;
  /** Its current version; none while nothing of it can be watched. */
  version: ClientVersionRow | undefined;
}

export const isApproved = ({ deliverable }: PortalVideo) =>
  deliverable.status === "approved" || deliverable.status === "delivered";

export const watchHref = (versionId: string) => `/portal/videos/${encodeURIComponent(versionId)}`;
