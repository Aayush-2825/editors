/**
 * `@repo/authz`: who may do what (ARCHITECTURE §5). Server-only.
 * `authorize` and `allowedActions` are pure over a `PolicyContext`, loaded by
 * `src/load/` through the scoped repository.
 */
export * from "./actor.js";
export * from "./actions.js";
export * from "./policy-context.js";
export {
  actorClassesFor,
  domainActorFor,
  findSeat,
  PLATFORM_CONSOLE_CLASSES,
  type ClassSubject,
} from "./actor-classes.js";
export * from "./load/index.js";
export { DELETED_KINDS, type DeletedFacts, type DeletedKind } from "./policy-context.js";
export { authorize } from "./authorize.js";
export { allowedActions, toPerm, type AllowedActions } from "./allowed-actions.js";
export { linkPermits } from "./rules/actions.js";
export { READ_ONLY_ALLOWED } from "./rules/read-only.js";
export { companyReads, inLinkScope } from "./rules/visibility.js";
export { seatEligible, type SeatEligibilityInput } from "./rules/seat-eligibility.js";
