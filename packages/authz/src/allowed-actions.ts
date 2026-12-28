import {
  DISABLED_WITH_TOOLTIP,
  RESOURCE_ACTIONS,
  type DenyReason,
  type Perm,
  type ResourceAction,
  type ResourceKind,
  type ResourceRef,
} from "./actions.js";
import { authorize } from "./authorize.js";
import type { PolicyContext } from "./policy-context.js";

export interface AllowedActions<A extends string> {
  actions: A[];
  denied: Partial<Record<A, DenyReason>>;
}

/** Actions left out of `_perm`: the `_perm` of a project, a task, a version and the workspace are frozen answers (#67, #73). */
const UNLISTED: { readonly [K in ResourceKind]?: readonly ResourceAction<K>[] } = {
  // Allowed exactly when `assign` is, which the web app reads in its place.
  // `create_storyboard` is answered by the list of a project's boards.
  project: ["assign_raw", "create_storyboard"],
  task: ["comment_internal"],
  // Allowed exactly when `request_review_client` and `set_client_visible` both are.
  version: ["send_to_client"],
  // Allowed exactly when `write_script` and `approve_script` are.
  workspace: ["create_script", "manage_templates"],
};

/** `authorize` over every action of the resource's kind (§5.4). Pure. */
export function allowedActions<K extends ResourceKind>(
  ctx: PolicyContext,
  resource: ResourceRef & { readonly kind: K },
): AllowedActions<ResourceAction<K>> {
  const result: AllowedActions<ResourceAction<K>> = { actions: [], denied: {} };
  const unlisted = (UNLISTED[resource.kind] ?? []) as readonly ResourceAction<K>[];
  for (const action of RESOURCE_ACTIONS[resource.kind] as readonly ResourceAction<K>[]) {
    if (unlisted.includes(action)) continue;
    const decision = authorize(ctx, resource, action);
    if (decision.allow) result.actions.push(action);
    else result.denied[action] = decision.reason;
  }
  return result;
}

/**
 * The `_perm` payload (§5.10). `denied` keeps only the reasons the UI shows
 * as a disabled control (`state`, `read_only`); every other denied action is
 * simply absent, so the UI hides it.
 */
export function toPerm<A extends string>(result: AllowedActions<A>, rowVersion?: number): Perm<A> {
  const denied: Partial<Record<A, DenyReason>> = {};
  let any = false;
  for (const [action, reason] of Object.entries(result.denied) as [A, DenyReason][]) {
    if (DISABLED_WITH_TOOLTIP.includes(reason)) {
      denied[action] = reason;
      any = true;
    }
  }
  const perm: Perm<A> = { actions: [...result.actions] };
  if (any) perm.denied = denied;
  if (rowVersion !== undefined) perm.rowVersion = rowVersion;
  return perm;
}
