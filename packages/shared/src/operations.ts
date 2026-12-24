/** P3-A2: deleted items, saved view choices and the workspace's time zone. */

/** How long a deleted item can be restored before the worker removes it (HUB-PLAN Q1). */
export const PURGE_AFTER_DAYS = 30;

/** The lists a person can save their view of (MASTER §6, P3-A2). */
export const VIEW_PREFERENCE_SCOPES = ["clients", "containers", "edited", "raw", "tasks", "shares", "tree"] as const;
export type ViewPreferenceScope = (typeof VIEW_PREFERENCE_SCOPES)[number];
export const VIEW_PREFERENCE_BYTES = 4096;

/** An IANA zone name is far shorter. */
export const TIME_ZONE_LENGTH = 64;
