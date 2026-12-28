/**
 * Request-scoped authorization (ARCHITECTURE §5): the caller's `Actor` is
 * resolved once per request and every decision goes through `@repo/authz`.
 * Routes switch to these helpers in A5.3b; `route-inventory.integration.test.ts`
 * lists the ones still to switch.
 */
import type { AppAuth } from "@repo/auth";
import {
  actorUserId,
  allowedActions,
  anonymousGuest,
  authorize,
  httpDenial,
  loadActor,
  loadGuestActor,
  loadPolicyContext,
  toPerm,
  type Action,
  type Actor,
  type AllowedActions,
  type Decision,
  type Denial,
  type PolicyContext,
  type PolicyRefs,
  type ResourceAction,
  type ResourceKind,
  type ResourceRef,
} from "@repo/authz";
import { createRepository, type Database, type ScopedRepository, type TenantContext } from "@repo/db";
import type { FastifyRequest } from "fastify";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { guestSessionRequired } from "../lib/guest-cookie.js";
import {
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
  type AuthenticatedActor,
} from "./auth-tenant.js";

const MESSAGES = {
  403: "You do not have permission to perform this action.",
  404: "Not found.",
  409: "The resource is not in a state that allows this.",
} as const;

/** A refused `authorize` decision, answered as `httpDenial` maps it (§5.4). */
export class AuthzDeniedError extends ApiHttpError {
  public readonly reason: Denial["reason"];

  constructor(denial: Denial) {
    const { status, code, reason } = httpDenial(denial);
    super(status, code, MESSAGES[status]);
    this.name = "AuthzDeniedError";
    this.reason = reason;
  }
}

export function assertAllowed(decision: Decision): void {
  if (!decision.allow) throw new AuthzDeniedError(decision);
}

const REF_KEYS = {
  project: "projectIds",
  task: "taskIds",
  deliverable: "deliverableIds",
  version: "versionIds",
  script: "scriptIds",
  script_version: "scriptVersionIds",
  storyboard: "storyboardIds",
  storyboard_version: "storyboardVersionIds",
  canvas: "canvasIds",
  canvas_publication: "canvasPublicationIds",
  comment: "commentIds",
  review_request: "requestIds",
  share_link: "shareLinkIds",
  payout_request: "payoutRequestIds",
  member: "memberIds",
  project_container: "containerIds",
  raw_folder: "rawFolderIds",
  project_file: "projectFileIds",
  channel: "channelIds",
  message: "messageIds",
  deleted_item: "deletedIds",
  own_view: null,
  workspace: null, // Every context carries the workspace.
} as const satisfies Record<ResourceKind, keyof PolicyRefs | null>;

export interface RequestAuthz {
  readonly actor: Actor;
  /** The signed-in account and its tenant; absent for a share-link guest. */
  readonly signedIn?: { readonly user: AuthenticatedActor; readonly tenant: TenantContext };
  readonly repo: ScopedRepository;
  /** The projects the decisions of this request were about: what a change there touched (§6.3). */
  readonly projectsSeen: ReadonlySet<string>;
  /** For pages: load once, then decide each row from the returned context. */
  load: (refs: PolicyRefs) => Promise<PolicyContext>;
  /** For one resource: loads it and throws `AuthzDeniedError` unless allowed. */
  authorize: <K extends ResourceKind>(
    resource: ResourceRef & { readonly kind: K },
    action: ResourceAction<K>,
  ) => Promise<PolicyContext>;
  /** Throws `AuthzDeniedError` unless allowed, against an already loaded context. */
  assert: (policy: PolicyContext, resource: ResourceRef, action: Action) => void;
  allowedActions: <K extends ResourceKind>(
    policy: PolicyContext,
    resource: ResourceRef & { readonly kind: K },
  ) => AllowedActions<ResourceAction<K>>;
}

function bind(repo: ScopedRepository, actor: Actor, signedIn?: RequestAuthz["signedIn"]): RequestAuthz {
  const projectsSeen = new Set<string>();
  const load = async (refs: PolicyRefs) => {
    const policy = await loadPolicyContext(repo, actor, refs);
    for (const id of policy.projects.keys()) projectsSeen.add(id);
    return policy;
  };
  const assert: RequestAuthz["assert"] = (policy, resource, action) =>
    assertAllowed(authorize(policy, resource, action));
  return {
    actor,
    ...(signedIn ? { signedIn } : {}),
    repo,
    projectsSeen,
    load,
    assert,
    allowedActions,
    authorize: async (resource, action) => {
      const key = REF_KEYS[resource.kind];
      const policy = await load(key ? { [key]: [resource.id] } : {});
      assert(policy, resource, action);
      return policy;
    },
  };
}

export interface AuthzDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const byRequest = new WeakMap<FastifyRequest, Promise<RequestAuthz>>();

function once(request: FastifyRequest, resolve: () => Promise<RequestAuthz>): Promise<RequestAuthz> {
  let pending = byRequest.get(request);
  if (!pending) {
    pending = resolve();
    byRequest.set(request, pending);
  }
  return pending;
}

/** What this request was authorised as, if it asked; for hooks that run after the handler. */
export const authzOfRequest = (request: FastifyRequest): Promise<RequestAuthz> | undefined => byRequest.get(request);

/**
 * The signed-in caller of a tenant route. Someone with no membership gets 403,
 * platform admins included (D17); per-resource denials follow `authorize`.
 */
export function requireRequestAuthz(deps: AuthzDeps, request: FastifyRequest): Promise<RequestAuthz> {
  return once(request, async () => {
    const user = await requireAuthenticatedActor(deps.auth, deps.db, request);
    const tenant = await resolveVerifiedTenantContext(deps.db, request, user, deps.domainConfig);
    const repo = createRepository(deps.db).scoped(tenant);
    const actor = await loadActor(repo, user);
    if (!actor || actor.kind === "platform_admin") {
      throw new ApiHttpError(403, "FORBIDDEN", "You do not have access to this workspace.");
    }
    return bind(repo, actor, { user, tenant });
  });
}

/**
 * A signed-in member's route whose decision is about the workspace itself:
 * throws unless `action` is allowed. `_perm` lists what else they may do.
 */
export async function requireWorkspaceAuthz(
  deps: AuthzDeps,
  request: FastifyRequest,
  action: ResourceAction<"workspace">,
) {
  const authz = await requireRequestAuthz(deps, request);
  const { repo } = authz;
  const ref = { kind: "workspace", id: repo.workspaceId } as const;
  const policy = await authz.authorize(ref, action);
  const { actor } = authz;
  if (actor.kind !== "member") {
    throw new ApiHttpError(403, "FORBIDDEN", MESSAGES[403]);
  }
  return {
    repo,
    workspaceId: repo.workspaceId,
    userId: actorUserId(actor)!,
    role: actor.role,
    name: authz.signedIn!.user.name,
    /** Throws unless this further action is allowed too. */
    require: (other: ResourceAction<"workspace">) => authz.assert(policy, ref, other),
    _perm: toPerm(authz.allowedActions(policy, ref)),
  };
}

/**
 * A guest behind a share-link session, or with `sessionId: null` whoever holds a
 * link without a passcode and has given no name (view-only). The caller has
 * checked the cookie and resolved the link's workspace. An address counts as
 * verified only in the session its code was entered in (D10).
 */
export function requireGuestAuthz(
  db: Database,
  request: FastifyRequest,
  session: { readonly workspaceId: string; readonly shareLinkId: string; readonly sessionId: string | null },
): Promise<RequestAuthz> {
  return once(request, async () => {
    const repo = createRepository(db).systemScope(session.workspaceId, "guest share link");
    const { sessionId, shareLinkId } = session;
    if (sessionId === null) return bind(repo, anonymousGuest(repo, shareLinkId));
    const actor = await loadGuestActor(repo, { sessionId, shareLinkId });
    if (!actor) throw guestSessionRequired();
    return bind(repo, actor);
  });
}
