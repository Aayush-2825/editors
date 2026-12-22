import { FolderXIcon } from "lucide-react";
import { EmptyState, ErrorState } from "@/components/ui";
import { ApiClientError } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy } from "@/lib/reason-copy";

const isHidden = (error: unknown) =>
  error instanceof ApiClientError && (error.status === 404 || error.status === 403);

/** A page that did not load. One that is deleted, hidden or never was looks the same, and names nothing. */
export function LoadFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (isHidden(error)) {
    return <EmptyState flat icon={<FolderXIcon strokeWidth={ICON_STROKE} />} message="This page is not available to you." />;
  }
  return <ErrorState flat message={errorCopy(error, "Could not load this.")} onRetry={onRetry} />;
}
