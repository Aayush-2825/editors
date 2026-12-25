import { ApiClientError } from "@/lib/api-client";

/** Going to and fro between two tabs asks for nothing new. */
const REST_MS = 30_000;
const REFUSED = [401, 403, 404];

interface Rested {
  data?: unknown;
  error: unknown;
  dataUpdatedAt: number;
  errorUpdatedAt: number;
}

/**
 * For the staff's lists that other people change while one looks elsewhere: read again on coming
 * back to the tab, once what is shown has rested. It is chosen for each query, since the portal, a
 * guest's page and the player share the client and must not. A query that is not `enabled` stays
 * unasked, and so does one that was refused.
 */
export const onReturn = {
  refetchOnWindowFocus: ({ state: { data, error, dataUpdatedAt, errorUpdatedAt } }: { state: Rested }): "always" | false => {
    if (data === undefined || (error instanceof ApiClientError && REFUSED.includes(error.status))) return false;
    return Date.now() - Math.max(dataUpdatedAt, errorUpdatedAt) >= REST_MS ? "always" : false;
  },
};
