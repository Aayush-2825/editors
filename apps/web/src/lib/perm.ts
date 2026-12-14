import type { Perm } from "@/lib/api-client";

/** Whether to render the control: allowed, or disabled by the read-only lock alone (§5.10). */
export const offers = (perm: Perm | undefined, action: string) =>
  Boolean(perm && (perm.actions.includes(action) || locked(perm, action)));

export const locked = (perm: Perm | undefined, action: string) =>
  perm?.denied?.[action] === "read_only";
