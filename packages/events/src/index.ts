/**
 * `@repo/events`: the outbox event catalogue, the relay's routing and the
 * relay itself (ARCHITECTURE §6.4, §6.5). Server-only. The relay takes its
 * store and queues from the caller, so this package has no database or Redis
 * client of its own.
 */
export * from "./catalogue.js";
export * from "./relay.js";
export * from "./replay.js";
export * from "./routes.js";
