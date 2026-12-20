/**
 * Visibility (§5.6 "assigned project" and task scope) as query conditions, for
 * lists that page or count in SQL: authorize the list itself first, then filter
 * by this. A list built this way holds exactly the rows `view` allows one at a
 * time. The `visible*` conditions are for staff and match nothing for clients.
 */
import {
  and,
  deliverableProjectOpenToClient,
  deliverables,
  hasClientVisibleVersion,
  inArray,
  tasks,
} from "@repo/db";
import type { PolicyContext } from "../policy-context.js";
import { among, anyOf } from "./conditions.js";

/** The projects a member may see; `null` is every project (owners and PMs). */
export function visibleProjectIds(ctx: PolicyContext): string[] | null {
  if (ctx.actor.kind !== "member") return [];
  if (ctx.memberProjectIds === null) return null;
  return [...new Set([...ctx.memberProjectIds, ...ctx.taskProjectIds])];
}

/** A `tasks` condition; `undefined` is every task (owners and PMs). */
export function visibleTaskCondition(ctx: PolicyContext) {
  const none = inArray(tasks.id, []);
  if (ctx.actor.kind !== "member") return none;
  if (ctx.memberProjectIds === null) return undefined;
  return (
    anyOf(among(tasks.projectId, [...ctx.memberProjectIds]), among(tasks.id, [...ctx.assignedTaskIds])) ?? none
  );
}

/** A `deliverables` condition; `undefined` is every deliverable (owners and PMs). */
export function visibleDeliverableCondition(ctx: PolicyContext) {
  const none = inArray(deliverables.id, []);
  if (ctx.actor.kind !== "member") return none;
  if (ctx.memberProjectIds === null) return undefined;
  return (
    anyOf(
      among(deliverables.projectId, [...ctx.memberProjectIds]),
      among(deliverables.taskId, [...ctx.assignedTaskIds]),
    ) ?? none
  );
}

/**
 * A `deliverables` condition for a client: in a granted project of their own
 * client, with a version they may see (Invariant 13). Archived ones included;
 * B6 decides that rule.
 */
export function clientDeliverableCondition(ctx: PolicyContext) {
  const none = inArray(deliverables.id, []);
  if (ctx.actor.kind !== "client") return none;
  return and(
    among(deliverables.projectId, [...(ctx.memberProjectIds ?? [])]) ?? none,
    deliverableProjectOpenToClient(ctx.actor.clientId),
    hasClientVisibleVersion(),
  )!;
}
