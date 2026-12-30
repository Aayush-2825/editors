"use client";

import { EmptyState, ErrorState } from "@/components/ui";
import { ApiClientError } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { usePlace } from "./hierarchy-context";
import { CodecArt } from "@/components/icons/codec-art";

const NOWHERE = { title: "Not available" };

export const isHidden = (error: unknown) =>
  error instanceof ApiClientError && (error.status === 404 || error.status === 403);

export interface LoadProblemProps {
  error: unknown;
  onRetry: () => void;
  /** Fixed copy for a failure that has none of its own. */
  message?: string;
}

/** A page of `/projects` that did not load. */
export function LoadFailure(props: LoadProblemProps) {
  usePlace(isHidden(props.error) ? NOWHERE : undefined);
  return <LoadProblem {...props} />;
}

/** What did not load. A thing that is deleted, hidden or never was looks the same, and names nothing. */
export function LoadProblem({ error, onRetry, message = "Could not load this." }: LoadProblemProps) {
  if (isHidden(error)) {
    return <EmptyState flat icon={<CodecArt name="emblem-denied" />} message="This page is not available to you." />;
  }
  return <ErrorState flat message={errorCopy(error, message)} onRetry={onRetry} />;
}
