import {
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  channelMembers,
  channels,
  desc,
  eq,
  inArray,
  isNull,
  messages,
  projectMemberAssignments,
  projects,
  sql,
  tasks,
  videoAssets,
  workspaceMembers,
  type Database,
} from "@repo/db";
import {
  canManageProjectsAndWorkflow,
  searchQuerySchema,
  WORKSPACE_ROLES,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { DomainConfig } from "../lib/domain.js";
import {
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";

export interface SearchRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        requireWorkspaceMember(ctx, ["platform_admin", ...WORKSPACE_ROLES]);

        const { q, limit } = request.query;
        const likePattern = `%${q}%`;
        const isManager = canManageProjectsAndWorkflow(
          ctx.role,
          ctx.isPlatformAdmin,
        );

        let allowedProjectIds: readonly string[] | null = null;
        if (ctx.role === "client_reviewer") {
          allowedProjectIds = ctx.allowedProjectIds;
        } else if (!isManager) {
          const assigned = await deps.db
            .select({ projectId: projectMemberAssignments.projectId })
            .from(projectMemberAssignments)
            .innerJoin(
              workspaceMembers,
              eq(projectMemberAssignments.memberId, workspaceMembers.id),
            )
            .where(
              and(
                eq(workspaceMembers.workspaceId, ctx.workspaceId),
                eq(workspaceMembers.userId, actor.userId),
              ),
            );
          allowedProjectIds = assigned.map((a) => a.projectId);
        }

        if (allowedProjectIds && allowedProjectIds.length === 0) {
          return { projects: [], tasks: [], videos: [], messages: [] };
        }

        const projectConds = [
          eq(projects.workspaceId, ctx.workspaceId),
          sql`(to_tsvector('english', ${projects.name} || ' ' || coalesce(${projects.description}, '')) @@ plainto_tsquery('english', ${q}) OR ${projects.name} ILIKE ${likePattern})`,
        ];
        if (allowedProjectIds) {
          projectConds.push(inArray(projects.id, allowedProjectIds));
        }
        const matchedProjects = await deps.db
          .select({
            id: projects.id,
            name: projects.name,
            status: projects.status,
          })
          .from(projects)
          .where(and(...projectConds))
          .orderBy(desc(projects.updatedAt))
          .limit(limit);

        const taskConds = [
          eq(tasks.workspaceId, ctx.workspaceId),
          sql`(to_tsvector('english', ${tasks.title} || ' ' || coalesce(${tasks.description}, '')) @@ plainto_tsquery('english', ${q}) OR ${tasks.title} ILIKE ${likePattern})`,
        ];
        if (allowedProjectIds) {
          taskConds.push(inArray(tasks.projectId, allowedProjectIds));
        }
        const matchedTasks =
          ctx.role === "client_reviewer"
            ? []
            : await deps.db
                .select({
                  id: tasks.id,
                  projectId: tasks.projectId,
                  title: tasks.title,
                  priority: tasks.priority,
                })
                .from(tasks)
                .where(and(...taskConds))
                .orderBy(desc(tasks.updatedAt))
                .limit(limit);

        const videoConds = [
          eq(videoAssets.workspaceId, ctx.workspaceId),
          isNull(videoAssets.deletedAt),
          sql`${videoAssets.title} ILIKE ${likePattern}`,
        ];
        if (allowedProjectIds) {
          videoConds.push(inArray(videoAssets.projectId, allowedProjectIds));
        }
        if (ctx.role === "client_reviewer") {
          videoConds.push(eq(videoAssets.isClientVisible, true));
        }
        const matchedVideos = await deps.db
          .select({
            id: videoAssets.id,
            projectId: videoAssets.projectId,
            title: videoAssets.title,
          })
          .from(videoAssets)
          .where(and(...videoConds))
          .orderBy(desc(videoAssets.updatedAt))
          .limit(limit);

        let matchedMessages: Array<{
          id: string;
          channelId: string;
          body: string;
        }> = [];
        if (ctx.role !== "client_reviewer") {
          const allWsChans = await deps.db
            .select({ id: channels.id, kind: channels.kind })
            .from(channels)
            .where(eq(channels.workspaceId, ctx.workspaceId));
          const dmIds = allWsChans
            .filter((c) => c.kind === "dm")
            .map((c) => c.id);
          const myDms = new Set<string>();
          if (dmIds.length > 0) {
            const mems = await deps.db
              .select({ channelId: channelMembers.channelId })
              .from(channelMembers)
              .where(
                and(
                  eq(channelMembers.userId, actor.userId),
                  inArray(channelMembers.channelId, dmIds),
                ),
              );
            for (const m of mems) myDms.add(m.channelId);
          }
          const allowedChanIds = allWsChans
            .filter((c) => c.kind !== "dm" || myDms.has(c.id))
            .map((c) => c.id);

          if (allowedChanIds.length > 0) {
            matchedMessages = await deps.db
              .select({
                id: messages.id,
                channelId: messages.channelId,
                body: messages.body,
              })
              .from(messages)
              .where(
                and(
                  eq(messages.workspaceId, ctx.workspaceId),
                  inArray(messages.channelId, allowedChanIds),
                  isNull(messages.deletedAt),
                  sql`(to_tsvector('english', ${messages.body}) @@ plainto_tsquery('english', ${q}) OR ${messages.body} ILIKE ${likePattern})`,
                ),
              )
              .orderBy(desc(messages.createdAt))
              .limit(limit);
          }
        }

        return {
          projects: matchedProjects,
          tasks: matchedTasks,
          videos: matchedVideos,
          messages: matchedMessages,
        };
      },
    );
  };
}
