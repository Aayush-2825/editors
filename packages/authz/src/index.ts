/**
 * `@repo/authz`: who may do what (ARCHITECTURE §5). Server-only.
 * `authorize` and `allowedActions` are pure over a loaded `PolicyContext`.
 */
export * from "./actor.js";
export * from "./actions.js";
export * from "./policy-context.js";
