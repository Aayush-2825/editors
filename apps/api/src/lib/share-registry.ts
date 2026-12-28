/** The rows of the share registry (B6-PLAN §5.4): staff only, and never a token, its hash or its key. */
import {
  and,
  countWhere,
  deliverables,
  desc,
  emailDeliveries,
  eq,
  guestIdentities,
  guestVerified,
  inArray,
  isLatestLinkMail,
  isNotNull,
  isNull,
  latestGuestName,
  or,
  projects,
  scripts,
  shareLinks,
  storyboards,
  canvases,
  users,
  type ScopedRepository,
} from "@repo/db";
import { shareLinkStatus } from "../commands/share-links.js";

type ShareLinkRow = typeof shareLinks.$inferSelect;

/** Shown for a link whose guests came more often than a page holds; `guestCount` counts them all. */
const GUESTS_SHOWN = 100;

/** The last mail to that address about that link did not arrive, as far as anyone knows. */
const undeliveredTo = (linkIds: readonly string[]) =>
  and(inArray(emailDeliveries.shareLinkId, [...linkIds]), inArray(emailDeliveries.status, ["failed", "unknown"]), isLatestLinkMail());

/** What the registry adds to the fields every link has, by link id. The same queries for one link or fifty. */
export async function registryFacts(repo: ScopedRepository, links: readonly ShareLinkRow[]) {
  const ids = links.map((link) => link.id);
  const [scopes, guests, undelivered] = [
    await repo
      .select({ id: shareLinks.id, videoName: deliverables.name, scriptTitle: scripts.title, storyboardTitle: storyboards.title, canvasProjectId: canvases.projectId, projectId: projects.id, projectName: projects.name, createdBy: users.name })
      .from(shareLinks)
      .leftJoin(deliverables, eq(deliverables.id, shareLinks.deliverableId))
      .leftJoin(scripts, eq(scripts.id, shareLinks.scriptId))
      .leftJoin(storyboards, eq(storyboards.id, shareLinks.storyboardId))
      .leftJoin(canvases, eq(canvases.id, shareLinks.canvasId))
      // A link to one video need not name its project, and one to a script, a board or a canvas never does.
      .leftJoin(
        projects,
        or(eq(projects.id, shareLinks.projectId), and(isNull(shareLinks.projectId), or(eq(projects.id, deliverables.projectId), eq(projects.id, scripts.projectId), eq(projects.id, storyboards.projectId), eq(projects.id, canvases.projectId)))),
      )
      .leftJoin(users, eq(users.id, shareLinks.createdById))
      .where(inArray(shareLinks.id, ids)),
    await repo
      .select({ id: guestIdentities.shareLinkId, count: countWhere(isNotNull(guestIdentities.lastSeenAt)) })
      .from(guestIdentities)
      .where(inArray(guestIdentities.shareLinkId, ids))
      .groupBy(guestIdentities.shareLinkId),
    await repo
      .select({ id: emailDeliveries.shareLinkId, count: countWhere(isNotNull(emailDeliveries.id)) })
      .from(emailDeliveries)
      .where(undeliveredTo(ids))
      .groupBy(emailDeliveries.shareLinkId),
  ];
  const scopeOf = new Map(scopes.map((row) => [row.id, row]));
  const guestsOf = new Map(guests.map((row) => [row.id, row.count]));
  const undeliveredOf = new Map(undelivered.map((row) => [row.id, row.count]));

  return new Map(
    links.map((link) => {
      const scope = scopeOf.get(link.id);
      const projectName = scope?.projectName ?? null;
      return [
        link.id,
        {
          label: link.label,
          target: {
            type: link.scopeType,
            name: { deliverable: scope?.videoName ?? null, folder: link.folderName, project: projectName, script: scope?.scriptTitle ?? null, storyboard: scope?.storyboardTitle ?? null, canvas: projectName }[link.scopeType],
            projectId: scope?.projectId ?? null,
            projectName,
          },
          status: shareLinkStatus(link),
          createdBy: scope?.createdBy ?? null,
          lastOpenedAt: link.lastOpenedAt,
          guestCount: guestsOf.get(link.id) ?? 0,
          undeliveredCount: undeliveredOf.get(link.id) ?? 0,
        },
      ];
    }),
  );
}

/** Who came through one link, latest first, and the addresses whose last mail did not arrive. */
export async function registryGuests(repo: ScopedRepository, shareLinkId: string) {
  const guests = await repo
    .select({ name: latestGuestName, email: guestIdentities.email, verified: guestVerified, lastSeenAt: guestIdentities.lastSeenAt })
    .from(guestIdentities)
    .where(and(eq(guestIdentities.shareLinkId, shareLinkId), isNotNull(guestIdentities.lastSeenAt)))
    .orderBy(desc(guestIdentities.lastSeenAt), guestIdentities.id)
    .limit(GUESTS_SHOWN);
  const mails = await repo
    .selectDistinct({ email: emailDeliveries.recipient })
    .from(emailDeliveries)
    .where(undeliveredTo([shareLinkId]))
    .orderBy(emailDeliveries.recipient)
    .limit(GUESTS_SHOWN);
  return { guests, undelivered: mails.map((mail) => mail.email) };
}
