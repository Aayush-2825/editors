import {
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  channels,
  canUserAccessChatChannel,
  desc,
  eq,
  inArray,
  isNull,
  messages,
  projectMemberAssignments,
  projects,
  tasks,
  deliverables,
  versions,
  workspaceMembers,
  createRepository,
  type Database,
  matchesText,
  ilike,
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
  const repository = createRepository(deps.db);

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
        const repo = repository.scoped(ctx);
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
          const assigned = await repo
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
          matchesText({ title: projects.name, body: projects.description, query: q, likePattern }),
        ];
        if (allowedProjectIds) {
          projectConds.push(inArray(projects.id, allowedProjectIds));
        }
        const matchedProjects = await repo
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
          matchesText({ title: tasks.title, body: tasks.description, query: q, likePattern }),
        ];
        if (allowedProjectIds) {
          taskConds.push(inArray(tasks.projectId, allowedProjectIds));
        }
        const matchedTasks =
          ctx.role === "client_reviewer"
            ? []
            : await repo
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
          eq(deliverables.workspaceId, ctx.workspaceId),
          isNull(deliverables.deletedAt),
          ilike(deliverables.name, likePattern),
        ];
        if (allowedProjectIds) {
          videoConds.push(inArray(deliverables.projectId, allowedProjectIds));
        }
        if (ctx.role === "client_reviewer") {
          // Clients find a deliverable only through a version shared with them.
          const visible = await repo
            .select({ deliverableId: versions.deliverableId })
            .from(versions)
            .where(and(eq(versions.isClientVisible, true), isNull(versions.deletedAt)));
          videoConds.push(inArray(deliverables.id, visible.map((v) => v.deliverableId)));
        }
        const matchedVideos = await repo
          .select({
            id: deliverables.id,
            projectId: deliverables.projectId,
            title: deliverables.name,
          })
          .from(deliverables)
          .where(and(...videoConds))
          .orderBy(desc(deliverables.updatedAt))
          .limit(limit);

        let matchedMessages: Array<{
          id: string;
          channelId: string;
          body: string;
        }> = [];
        if (ctx.role !== "client_reviewer") {
          const allWsChans = await repo
            .select({
              id: channels.id,
              workspaceId: channels.workspaceId,
              kind: channels.kind,
              projectId: channels.projectId,
            })
            .from(channels)
            .where(eq(channels.workspaceId, ctx.workspaceId));
          const allowedChanIds: string[] = [];
          for (const channel of allWsChans) {
            if (
              await canUserAccessChatChannel(
                repo,
                {
                  userId: actor.userId,
                  role: ctx.role,
                  isPlatformAdmin: ctx.isPlatformAdmin,
                },
                channel,
              )
            ) {
              allowedChanIds.push(channel.id);
            }
          }

          if (allowedChanIds.length > 0) {
            matchedMessages = await repo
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
                  matchesText({ title: messages.body, query: q, likePattern }),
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
