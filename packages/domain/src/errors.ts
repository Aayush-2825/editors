/**
 * Domain errors. A3.2 maps each `code` to an HTTP 409 body (ARCHITECTURE §4,
 * §6.6, F9).
 */

export type DomainErrorCode = "INVALID_TRANSITION" | "SYSTEM_TRANSITION" | "STALE_RESOURCE";

export abstract class DomainError extends Error {
  abstract readonly code: DomainErrorCode;
  readonly httpStatus = 409 as const;
}

export interface InvalidTransitionDetails {
  readonly machine: string;
  readonly from: string;
  /**
   * The command asked for. A request that names a target state instead
   * (`transitionTo`, a Kanban drop) and matches no row uses `"move"`.
   */
  readonly command: string;
  /** The target state, when the request named one. */
  readonly to?: string;
  /** Commands this actor may run from `from`, sorted. Guards are not evaluated. */
  readonly allowed: readonly string[];
  /** Set when a guard refused the transition, or the actor is not in the row. */
  readonly reason?: string;
}

/** `409 INVALID_TRANSITION` with `allowed: string[]`. */
export class InvalidTransitionError extends DomainError {
  readonly code: "INVALID_TRANSITION" | "SYSTEM_TRANSITION" = "INVALID_TRANSITION";
  readonly machine: string;
  readonly from: string;
  readonly command: string;
  readonly to: string | undefined;
  readonly allowed: readonly string[];
  readonly reason: string | undefined;

  constructor(details: InvalidTransitionDetails) {
    super(
      `${details.machine}: "${details.command}" is not allowed from "${details.from}"` +
        (details.to !== undefined ? ` to "${details.to}"` : "") +
        (details.reason ? ` (${details.reason})` : ""),
    );
    this.name = "InvalidTransitionError";
    this.machine = details.machine;
    this.from = details.from;
    this.command = details.command;
    this.to = details.to;
    this.allowed = details.allowed;
    this.reason = details.reason;
  }
}

/**
 * `409 SYSTEM_TRANSITION`: a person asked for a move only the system makes.
 * `flow` names the user flow that leads there (F9: the UI opens it or snaps back).
 */
export class SystemTransitionError extends InvalidTransitionError {
  override readonly code = "SYSTEM_TRANSITION" as const;
  readonly flow: string | undefined;

  constructor(details: InvalidTransitionDetails & { readonly flow?: string }) {
    super({ ...details, reason: details.reason ?? "system_only" });
    this.name = "SystemTransitionError";
    this.flow = details.flow;
  }
}

/** `409 STALE_RESOURCE` with the current resource in the body (§6.6). */
export class StaleResourceError<TCurrent = unknown> extends DomainError {
  readonly code = "STALE_RESOURCE" as const;
  readonly resource: string;
  readonly id: string;
  readonly expectedRowVersion: number;
  readonly current: TCurrent;

  constructor(details: {
    readonly resource: string;
    readonly id: string;
    readonly expectedRowVersion: number;
    readonly current: TCurrent;
  }) {
    super(
      `${details.resource} ${details.id} changed since row version ${details.expectedRowVersion}`,
    );
    this.name = "StaleResourceError";
    this.resource = details.resource;
    this.id = details.id;
    this.expectedRowVersion = details.expectedRowVersion;
    this.current = details.current;
  }
}
