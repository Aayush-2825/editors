import { ALLOW, deny, RESOURCE_ACTIONS, type Action, type Decision, type ResourceRef } from "./actions.js";
import type { PolicyContext } from "./policy-context.js";
import { actionRule } from "./rules/actions.js";
import { READ_ONLY_ALLOWED } from "./rules/read-only.js";
import { resolveTarget } from "./rules/target.js";
import { visibility } from "./rules/visibility.js";

/**
 * May the actor perform `action` on `resource`? Pure: reads only `ctx` (§5.4).
 *
 * Order: the resource exists (`not_found`), the actor may see it (D17,
 * project scope, client visibility, link scope), the workspace is not
 * suspended, the matrix and separation of duties, the resource state, and
 * last the read-only allowlist (§5.7). A read-only lock outranks `state`.
 */
export function authorize(ctx: PolicyContext, resource: ResourceRef, action: Action): Decision {
  if (!(RESOURCE_ACTIONS[resource.kind] as readonly Action[]).includes(action)) {
    throw new Error(`authorize: "${action}" is not an action on a ${resource.kind}`);
  }
  const target = resolveTarget(ctx, resource);
  if (!target) return deny("not_found");

  const seen = visibility(ctx, target);
  if (!seen.allow) return seen;
  // Suspended: no new playback, upload or any other authorization (§5.8).
  if (ctx.workspace.status === "suspended") return deny("read_only");

  const decision = actionRule(ctx, target, action);
  const locked = ctx.workspace.status === "read_only" && !READ_ONLY_ALLOWED.has(action);
  if (!decision.allow) {
    return locked && decision.reason === "state" ? deny("read_only") : decision;
  }
  return locked ? deny("read_only") : ALLOW;
}
