/**
 * `@repo/events`: the outbox event catalogue and the relay's routing
 * (ARCHITECTURE §6.4, §6.5). Server-only; no database access.
 */
export * from "./catalogue.js";
export * from "./routes.js";
