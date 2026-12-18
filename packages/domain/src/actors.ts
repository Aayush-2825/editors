/**
 * Actor classes named in the transition tables (ARCHITECTURE §4).
 *
 * The domain only checks membership. Which classes a real caller holds (is
 * this user the task's assignee, the request's requester, an eligible
 * reviewer?) is decided by `@repo/authz` from row data (A5), which then
 * passes the resulting classes here.
 */
export const ACTOR_CLASSES = [
  "system",
  "owner",
  "pm",
  "assignee",
  "requester",
  "reviewer",
  "recipient",
  "platform_admin",
] as const;

export type ActorClass = (typeof ACTOR_CLASSES)[number];
export type UserActorClass = Exclude<ActorClass, "system">;

export const USER_ACTOR_CLASSES: readonly UserActorClass[] = ACTOR_CLASSES.filter(
  (actorClass): actorClass is UserActorClass => actorClass !== "system",
);

/** Background work: workers, webhooks, and transitions caused by other commands. */
export interface SystemActor {
  readonly kind: "system";
}

/** A signed-in person, with the classes `@repo/authz` resolved for this resource. */
export interface UserActor {
  readonly kind: "user";
  readonly userId: string;
  readonly classes: readonly UserActorClass[];
}

export type Actor = SystemActor | UserActor;

export const SYSTEM_ACTOR: SystemActor = Object.freeze({ kind: "system" });

export function userActor(userId: string, classes: readonly UserActorClass[]): UserActor {
  return { kind: "user", userId, classes };
}

export function actorMatches(actor: Actor, allowed: readonly ActorClass[]): boolean {
  if (actor.kind === "system") return allowed.includes("system");
  return actor.classes.some((actorClass) => allowed.includes(actorClass));
}
