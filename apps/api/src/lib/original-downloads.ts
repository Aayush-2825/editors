/**
 * Handing an original to someone outside the studio (F8). They hold an address
 * that works without us, so it is short, and what is written down is that they
 * were allowed it: whether they fetched it is not known here. The studio's own
 * downloads are not written down.
 */
import type { Actor } from "@repo/authz";
import { auditLogs, generateId, type ScopedRepository } from "@repo/db";
import type { AuditSource } from "../commands/support.js";

export const isOutside = (actor: Actor) => actor.kind === "client" || actor.kind === "guest";

/** Seconds. Outside: a revoked link or grant stops giving the file soon after (B6-PLAN §3). */
export const originalTtl = (actor: Actor) => (isOutside(actor) ? 300 : 900);

/** Call before the addresses are answered: without its row, no one gets a file. */
export async function auditDownloads(
  repo: ScopedRepository,
  actor: Actor,
  source: AuditSource,
  from: "version" | "folder" | "share_link",
  files: readonly { readonly id: string; readonly deliverableId: string }[],
): Promise<void> {
  if (!isOutside(actor) || files.length === 0) return;
  const guest = actor.kind === "guest" ? { shareLinkId: actor.shareLinkId, guestIdentityId: actor.guestId || null, actor: { kind: "guest", id: actor.guestId || null } } : {};
  await repo.insert(auditLogs).values(
    files.map((file) => ({
      id: generateId(),
      workspaceId: repo.workspaceId,
      actorUserId: source.actorUserId,
      ipAddress: source.ipAddress ?? null,
      userAgent: source.userAgent ?? null,
      action: "asset.download_authorized",
      targetType: "version",
      targetId: file.id,
      metadata: { deliverableId: file.deliverableId, from, ...guest },
    })),
  );
}
