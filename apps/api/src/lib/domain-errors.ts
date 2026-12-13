import {
  DomainError,
  InvalidTransitionError,
  StaleResourceError,
  SystemTransitionError,
} from "@repo/domain";

/**
 * The 409 body for a domain error (ARCHITECTURE §4, §6.6, F9):
 * - `INVALID_TRANSITION`: `{ machine, from, command, to?, allowed, reason? }`
 * - `SYSTEM_TRANSITION`: the same plus `flow` (the UI opens that flow or snaps back)
 * - `STALE_RESOURCE`: `{ resource, id, expectedRowVersion, current }`, where
 *   `current` is the resource as the caller's route projects it
 */
export function domainErrorBody(error: DomainError): Record<string, unknown> {
  const base = { code: error.code, message: error.message };
  if (error instanceof StaleResourceError) {
    return {
      ...base,
      resource: error.resource,
      id: error.id,
      expectedRowVersion: error.expectedRowVersion,
      current: error.current,
    };
  }
  if (error instanceof InvalidTransitionError) {
    return {
      ...base,
      machine: error.machine,
      from: error.from,
      command: error.command,
      ...(error.to !== undefined ? { to: error.to } : {}),
      allowed: [...error.allowed],
      ...(error.reason !== undefined ? { reason: error.reason } : {}),
      ...(error instanceof SystemTransitionError ? { flow: error.flow ?? null } : {}),
    };
  }
  return base;
}

export { DomainError };
