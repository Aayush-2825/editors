import type { AppAuth } from "@repo/auth";
import {
  toClientView,
  visibleDeliverableCondition,
  visibleProjectIds,
  visibleTaskCondition,
  type ClientActor,
  type PolicyContext,
} from "@repo/authz";
import {
  and,
  channels,
  canUserAccessChatChannel,
  desc,
  eq,
  inArray,
  isNull,
  messages,
  or,
  projects,
  tasks,
  deliverables,
  versions,
  type Database,
  type ScopedRepository,
  matchesText,
  ilike,
} from "@repo/db";
import { searchQuerySchema } from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { DomainConfig } from "../lib/domain.js";
import { externalMedia } from "../lib/external-media.js";
import { requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";

export interface SearchRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

interface Query {
  readonly q: string;
  readonly limit: number;
}

const nothing = () => ({ projects: [], tasks: [], videos: [], messages: [] });

/**
 * Clients match project and video names only, over what they are granted and
 * was shared with them; the client projections build every result (§5.9).
 */
async function clientSearch(
  authz: RequestAuthz,
  actor: ClientActor,
  policy: PolicyContext,
  { q, limit }: Query,
) {
  const { repo } = authz;
  const granted = [...(policy.memberProjectIds ?? [])];
  if (granted.length === 0) return nothing();
  const likePattern = `%${q}%`;
  const theirs = and(
    inArray(projects.id, granted),
    or(eq(projects.clientId, actor.clientId), isNull(projects.clientId)),
  );

  const projectRows = await repo
    .select({ id: projects.id })
    .from(projects)
    .where(and(theirs, ilike(projects.name, likePattern)))
    .orderBy(desc(projects.updatedAt))
    .limit(limit);
  const videoRows = await repo
    .select({ id: deliverables.id })
    .from(deliverables)
    .where(
      and(
        isNull(deliverables.deletedAt),
        ilike(deliverables.name, likePattern),
        inArray(deliverables.projectId, repo.select({ id: projects.id }).from(projects).where(theirs)),
        inArray(
          deliverables.id,
          repo
            .select({ id: versions.deliverableId })
            .from(versions)
            .where(and(eq(versions.isClientVisible, true), isNull(versions.deletedAt))),
        ),
      ),
    )
    .orderBy(desc(deliverables.updatedAt))
    .limit(limit);

  const projectIds = projectRows.map((row) => row.id);
  const media = await externalMedia(authz, {
    projectIds,
    deliverableIds: videoRows.map((row) => row.id),
    versionIds: [],
  });

  return {
    projects: projectIds
      .map((id) => toClientView.project(media.policy, media.data, id))
      .filter((project) => project !== null)
      .map(({ id, name, status }) => ({ id, name, status })),
    tasks: [],
    videos: media.deliverables.map(({ id, projectId, name }) => ({ id, projectId, title: name })),
    messages: [],
  };
}

/** Chat access rules move to `@repo/authz` with the chat routes (A5.3b PR 7). */
async function matchingMessages(
  repo: ScopedRepository,
  member: { userId: string; role: Parameters<typeof canUserAccessChatChannel>[1]["role"] },
  { q, limit }: Query,
) {
  const all = await repo
    .select({
      id: channels.id,
      workspaceId: channels.workspaceId,
      kind: channels.kind,
      projectId: channels.projectId,
    })
    .from(channels);
  const allowed: string[] = [];
  for (const channel of all) {
    // The platform flag grants nothing on a tenant route (D17).
    if (await canUserAccessChatChannel(repo, { ...member, isPlatformAdmin: false }, channel)) {
      allowed.push(channel.id);
    }
  }
  if (allowed.length === 0) return [];

  return repo
    .select({ id: messages.id, channelId: messages.channelId, body: messages.body })
    .from(messages)
    .where(
      and(
        inArray(messages.channelId, allowed),
        isNull(messages.deletedAt),
        matchesText({ title: messages.body, query: q, likePattern: `%${q}%` }),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(limit);
}

export function createSearchRoutes(
  deps: SearchRoutesDeps,
): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      "/api/v1/workspace/search",
      {
        schema: {
          querystring: searchQuerySchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const policy = await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "view");
        if (actor.kind === "client") return clientSearch(authz, actor, policy, request.query);
        if (actor.kind !== "member") return nothing();

        const visible = visibleProjectIds(policy);
        if (visible && visible.length === 0) return nothing();

        const { q, limit } = request.query;
        const likePattern = `%${q}%`;

        const matchedProjects = await repo
          .select({ id: projects.id, name: projects.name, status: projects.status })
          .from(projects)
          .where(
            and(
              matchesText({ title: projects.name, body: projects.description, query: q, likePattern }),
              visible ? inArray(projects.id, visible) : undefined,
            ),
          )
          .orderBy(desc(projects.updatedAt))
          .limit(limit);

        const matchedTasks = await repo
          .select({
            id: tasks.id,
            projectId: tasks.projectId,
            title: tasks.title,
            priority: tasks.priority,
          })
          .from(tasks)
          .where(
            and(
              matchesText({ title: tasks.title, body: tasks.description, query: q, likePattern }),
              visibleTaskCondition(policy),
            ),
          )
          .orderBy(desc(tasks.updatedAt))
          .limit(limit);

        const matchedVideos = await repo
          .select({ id: deliverables.id, projectId: deliverables.projectId, title: deliverables.name })
          .from(deliverables)
          .where(
            and(
              isNull(deliverables.deletedAt),
              ilike(deliverables.name, likePattern),
              visibleDeliverableCondition(policy),
            ),
          )
          .orderBy(desc(deliverables.updatedAt))
          .limit(limit);

        return {
          projects: matchedProjects,
          tasks: matchedTasks,
          videos: matchedVideos,
          messages: await matchingMessages(repo, { userId: actor.userId, role: actor.role }, request.query),
        };
      },
    );
  };
}
