/** Limits and words of scripts (SCRIPTS-V2-PLAN §2), for the schema and the contracts alike. */
/** Where the work on a script stands. `approved` is written by a review's outcome only (SCRIPTS-V2-PLAN §5.4). */
export const SCRIPT_PRODUCTION_STATUSES = ["idea", "drafted", "approved", "shot", "edited"] as const;
export type ScriptProductionStatus = (typeof SCRIPT_PRODUCTION_STATUSES)[number];
export const SCRIPT_HOOK_LENGTH = 300;
export const SCRIPT_PLATFORM_LENGTH = 60;
export const SCRIPT_MAX_DURATION_SECONDS = 36_000;
export const SCRIPT_TEMPLATE_NAME_LENGTH = 120;
export const SCRIPT_TEMPLATE_DESCRIPTION_LENGTH = 500;
/** Characters of a block's id in a script's document. */
export const SCRIPT_BLOCK_ID_LENGTH = 120;
