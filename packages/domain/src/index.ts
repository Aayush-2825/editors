/**
 * `@repo/domain`: state machines for every stateful resource (ARCHITECTURE §4).
 * Server-only and pure: no database access, no I/O. Callers persist the
 * result with `expectedRowVersion` and run the returned effects.
 */
export * from "./actors.js";
export * from "./billing.js";
export * from "./errors.js";
export * from "./machine.js";
export * from "./machines/index.js";
