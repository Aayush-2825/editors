import {
  InvalidTransitionError,
  StaleResourceError,
  SystemTransitionError,
  taskMachine,
  userActor,
} from "@repo/domain";
import { describe, expect, it } from "vitest";
import { DomainError, domainErrorBody } from "./domain-errors.js";

function caught(work: () => unknown): DomainError {
  try {
    work();
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error("expected a domain error");
}

const editor = userActor("u1", ["assignee"]);

describe("domainErrorBody", () => {
  it("INVALID_TRANSITION carries machine, from, command, to, allowed and reason", () => {
    const error = caught(() => taskMachine.transitionTo({ from: "in_progress", to: "backlog", actor: editor }));
    expect(error).toBeInstanceOf(InvalidTransitionError);
    expect(domainErrorBody(error)).toEqual({
      code: "INVALID_TRANSITION",
      message: expect.any(String),
      machine: "task",
      from: "in_progress",
      command: "move",
      to: "backlog",
      allowed: [],
    });
  });

  it("SYSTEM_TRANSITION adds flow", () => {
    const error = caught(() => taskMachine.transitionTo({ from: "in_progress", to: "in_review", actor: editor }));
    expect(error).toBeInstanceOf(SystemTransitionError);
    expect(domainErrorBody(error)).toEqual({
      code: "SYSTEM_TRANSITION",
      message: expect.any(String),
      machine: "task",
      from: "in_progress",
      command: "open_review",
      to: "in_review",
      allowed: [],
      reason: "system_only",
      flow: "request_review",
    });
  });

  it("STALE_RESOURCE carries the current resource", () => {
    const error = new StaleResourceError({
      resource: "task",
      id: "t1",
      expectedRowVersion: 2,
      current: { id: "t1", rowVersion: 3 },
    });
    expect(domainErrorBody(error)).toEqual({
      code: "STALE_RESOURCE",
      message: expect.any(String),
      resource: "task",
      id: "t1",
      expectedRowVersion: 2,
      current: { id: "t1", rowVersion: 3 },
    });
  });
});
