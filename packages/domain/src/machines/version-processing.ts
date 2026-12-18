import { defineMachine } from "../machine.js";

/** §4.1 `processing_status`. */
export const VERSION_PROCESSING_STATUSES = [
  "uploading",
  "processing",
  "ready",
  "failed",
  "trashed",
] as const;
export type VersionProcessingStatus = (typeof VERSION_PROCESSING_STATUSES)[number];

export const VERSION_PROCESSING_COMMANDS = [
  "start_processing",
  "mark_ready",
  "mark_failed",
  "retry",
  "trash",
] as const;
export type VersionProcessingCommand = (typeof VERSION_PROCESSING_COMMANDS)[number];

export const versionProcessingMachine = defineMachine<VersionProcessingStatus, VersionProcessingCommand>({
  name: "version.processing",
  states: VERSION_PROCESSING_STATUSES,
  commands: VERSION_PROCESSING_COMMANDS,
  initial: "uploading",
  terminal: ["trashed"],
  transitions: [
    { from: "uploading", to: "processing", command: "start_processing", actors: ["system"] },
    // D7: the caller supersedes the previous version's open request in the same transaction.
    {
      from: "processing",
      to: "ready",
      command: "mark_ready",
      actors: ["system"],
      effects: ["recompute_task"],
    },
    { from: "processing", to: "failed", command: "mark_failed", actors: ["system"] },
    { from: "failed", to: "processing", command: "retry", actors: ["system", "owner", "pm"] },
    {
      from: ["uploading", "processing", "ready", "failed"],
      to: "trashed",
      command: "trash",
      actors: ["owner", "pm"],
      effects: ["audit", "recompute_task"],
    },
  ],
});
