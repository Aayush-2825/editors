import type { Perm } from "@/lib/api-client";

/** Whether to render the control: allowed, or disabled by the read-only lock alone (§5.10). */
export const offers = (perm: Perm | undefined, action: string) =>
  Boolean(perm && (perm.actions.includes(action) || locked(perm, action)));

/**
 * "Send to client". The server never names that action in a `_perm`: it is allowed
 * exactly when these two are, asking the client and showing them the version.
 */
export const offersSendToClient = (perm: Perm | undefined) =>
  offers(perm, "request_review_client") && offers(perm, "set_client_visible");

/** Whether the workspace is read-only, as far as anything this person may otherwise do tells it. */
export const isLocked = (perm: Perm | undefined) => Object.values(perm?.denied ?? {}).includes("read_only");

export const locked = (perm: Perm | undefined, action: string) =>
  perm?.denied?.[action] === "read_only";
