import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  asc,
  channelMembers,
  channels,
  eq,
  generateId,
  inArray,
  isNull,
  messages,
  notifications,
  projectMemberAssignments,
  projects,
  users,
  workspaceMembers,
  type Database,
} from "@repo/db";
import {
  canAccessWorkspaceChat,
  canManageProjectsAndWorkflow,
  canSendDirectMessage,
  createChannelSchema,
  createDmSchema,
  createMessageSchema,
  INTERNAL_TENANT_ROLES,
  type WorkspaceRole,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import {
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";

export interface ChatRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const CHAT_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

export function createChatRoutes(deps: ChatRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/channels", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      requireWorkspaceMember(ctx, CHAT_ROLES);
      if (!canAccessWorkspaceChat(ctx.role) && !ctx.isPlatformAdmin) {
        throw new ApiHttpError(403, "FORBIDDEN", "Chat access denied.");
      }

      let rows = await deps.db
        .select()
        .from(channels)
        .where(eq(channels.workspaceId, ctx.workspaceId))
        .orderBy(asc(channels.createdAt));

      if (rows.length === 0) {
        const defaultId = generateId();
        const [created] = await deps.db
          .insert(channels)
          .values({
            id: defaultId,
            workspaceId: ctx.workspaceId,
            kind: "workspace",
            name: "general",
            createdById: actor.userId,
          })
          .returning();
        if (created) rows = [created];
      }

      const dmChannelIds = rows.filter((r) => r.kind === "dm").map((r) => r.id);
      const myDmSet = new Set<string>();
      if (dmChannelIds.length > 0) {
        const mems = await deps.db
          .select({ channelId: channelMembers.channelId })
          .from(channelMembers)
          .where(
            and(
              eq(channelMembers.userId, actor.userId),
              inArray(channelMembers.channelId, dmChannelIds),
            ),
          );
        for (const m of mems) myDmSet.add(m.channelId);
      }

      const visible = rows.filter(
        (r) => r.kind !== "dm" || myDmSet.has(r.id),
      );
      return { channels: visible };
    });

    app.post(
      "/api/v1/workspace/channels",
      {
        schema: {
          body: createChannelSchema,
        },
      },
      async (request, reply) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        requireActiveWritableWorkspace(ctx, CHAT_ROLES);

        const body = request.body;
        if (
          body.kind === "workspace" &&
          !canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)
        ) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only owners and project managers can create workspace channels.",
          );
        }

        if (body.projectId) {
          const [proj] = await deps.db
            .select({ id: projects.id })
            .from(projects)
            .where(
              and(
                eq(projects.id, body.projectId),
                eq(projects.workspaceId, ctx.workspaceId),
              ),
            )
            .limit(1);
          if (!proj) {
            throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
          }
        }

        const [created] = await deps.db
          .insert(channels)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            kind: body.kind,
            name: body.name,
            projectId: body.projectId ?? null,
            createdById: actor.userId,
          })
          .returning();

        return reply.status(201).send({ channel: created });
      },
    );

    app.post(
      "/api/v1/workspace/dms",
      {
        schema: {
          body: createDmSchema,
        },
      },
      async (request, reply) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        requireActiveWritableWorkspace(ctx, CHAT_ROLES);

        const { recipientUserId } = request.body;
        if (recipientUserId === actor.userId) {
          throw new ApiHttpError(400, "INVALID_RECIPIENT", "Cannot DM yourself.");
        }

        const [recipient] = await deps.db
          .select({
            memberId: workspaceMembers.id,
            userId: workspaceMembers.userId,
            role: workspaceMembers.role,
            name: users.name,
          })
          .from(workspaceMembers)
          .innerJoin(users, eq(workspaceMembers.userId, users.id))
          .where(
            and(
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
              eq(workspaceMembers.userId, recipientUserId),
            ),
          )
          .limit(1);

        if (!recipient) {
          throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Recipient not in workspace.");
        }

        const [senderMember] = await deps.db
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, ctx.workspaceId),
              eq(workspaceMembers.userId, actor.userId),
            ),
          )
          .limit(1);

        let shareActiveProject = false;
        if (senderMember) {
          const senderProj = await deps.db
            .select({ projectId: projectMemberAssignments.projectId })
            .from(projectMemberAssignments)
            .where(eq(projectMemberAssignments.memberId, senderMember.id));
          const recipProj = await deps.db
            .select({ projectId: projectMemberAssignments.projectId })
            .from(projectMemberAssignments)
            .where(eq(projectMemberAssignments.memberId, recipient.memberId));
          const senderSet = new Set(senderProj.map((p) => p.projectId));
          shareActiveProject = recipProj.some((p) => senderSet.has(p.projectId));
        }

        if (!canSendDirectMessage(ctx.role, recipient.role, shareActiveProject)) {
          throw new ApiHttpError(
            403,
            "DM_POLICY_BLOCKED",
            "Direct messages between editors/scriptwriters require a shared project.",
          );
        }

        // Reuse existing DM channel if one already exists between the two users
        const existingDms = await deps.db
          .select()
          .from(channels)
          .where(
            and(
              eq(channels.workspaceId, ctx.workspaceId),
              eq(channels.kind, "dm"),
            ),
          );

        for (const dm of existingDms) {
          const mems = await deps.db
            .select({ userId: channelMembers.userId })
            .from(channelMembers)
            .where(eq(channelMembers.channelId, dm.id));
          const ids = new Set(mems.map((m) => m.userId));
          if (ids.size === 2 && ids.has(actor.userId) && ids.has(recipientUserId)) {
            return reply.status(200).send({ channel: dm });
          }
        }

        const channelId = generateId();
        const created = await deps.db.transaction(async (tx) => {
          const [ch] = await tx
            .insert(channels)
            .values({
              id: channelId,
              workspaceId: ctx.workspaceId,
              kind: "dm",
              name: `${actor.name} · ${recipient.name}`,
              createdById: actor.userId,
            })
            .returning();

          await tx.insert(channelMembers).values([
            {
              id: generateId(),
              workspaceId: ctx.workspaceId,
              channelId,
              userId: actor.userId,
            },
            {
              id: generateId(),
              workspaceId: ctx.workspaceId,
              channelId,
              userId: recipientUserId,
            },
          ]);

          return ch;
        });

        return reply.status(201).send({ channel: created });
      },
    );

    app.get(
      "/api/v1/workspace/channels/:channelId/messages",
      {
        schema: {
          params: z.object({ channelId: z.string().min(1) }),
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
        requireWorkspaceMember(ctx, CHAT_ROLES);

        const [chan] = await deps.db
          .select()
          .from(channels)
          .where(
            and(
              eq(channels.id, request.params.channelId),
              eq(channels.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!chan) {
          throw new ApiHttpError(404, "CHANNEL_NOT_FOUND", "Channel not found.");
        }

        if (chan.kind === "dm") {
          const [mem] = await deps.db
            .select({ id: channelMembers.id })
            .from(channelMembers)
            .where(
              and(
                eq(channelMembers.channelId, chan.id),
                eq(channelMembers.userId, actor.userId),
              ),
            )
            .limit(1);
          if (!mem) {
            throw new ApiHttpError(403, "FORBIDDEN", "Not a participant in this DM.");
          }
        }

        const rows = await deps.db
          .select({
            id: messages.id,
            channelId: messages.channelId,
            authorUserId: messages.authorUserId,
            authorName: users.name,
            threadParentId: messages.threadParentId,
            body: messages.body,
            createdAt: messages.createdAt,
          })
          .from(messages)
          .innerJoin(users, eq(messages.authorUserId, users.id))
          .where(
            and(
              eq(messages.channelId, chan.id),
              eq(messages.workspaceId, ctx.workspaceId),
              isNull(messages.deletedAt),
            ),
          )
          .orderBy(asc(messages.createdAt))
          .limit(200);

        return { channel: chan, messages: rows };
      },
    );

    app.post(
      "/api/v1/workspace/channels/:channelId/messages",
      {
        schema: {
          params: z.object({ channelId: z.string().min(1) }),
          body: createMessageSchema,
        },
      },
      async (request, reply) => {
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        requireActiveWritableWorkspace(ctx, CHAT_ROLES);

        const [chan] = await deps.db
          .select()
          .from(channels)
          .where(
            and(
              eq(channels.id, request.params.channelId),
              eq(channels.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!chan) {
          throw new ApiHttpError(404, "CHANNEL_NOT_FOUND", "Channel not found.");
        }

        if (chan.kind === "dm") {
          const [mem] = await deps.db
            .select({ id: channelMembers.id })
            .from(channelMembers)
            .where(
              and(
                eq(channelMembers.channelId, chan.id),
                eq(channelMembers.userId, actor.userId),
              ),
            )
            .limit(1);
          if (!mem) {
            throw new ApiHttpError(403, "FORBIDDEN", "Not a participant in this DM.");
          }
        }

        const [created] = await deps.db
          .insert(messages)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            channelId: chan.id,
            authorUserId: actor.userId,
            threadParentId: request.body.threadParentId ?? null,
            body: request.body.body,
          })
          .returning();

        // Notify DM recipients or @mentioned workspace members
        if (chan.kind === "dm") {
          const peers = await deps.db
            .select({ userId: channelMembers.userId })
            .from(channelMembers)
            .where(eq(channelMembers.channelId, chan.id));
          for (const peer of peers) {
            if (peer.userId === actor.userId) continue;
            await deps.db.insert(notifications).values({
              id: generateId(),
              workspaceId: ctx.workspaceId,
              userId: peer.userId,
              type: "dm",
              title: `New message from ${actor.name}`,
              body: request.body.body.slice(0, 140),
              linkUrl: `/chat?channelId=${encodeURIComponent(chan.id)}`,
            });
          }
        }

        return reply.status(201).send({
          message: {
            ...created,
            authorName: actor.name,
          },
        });
      },
    );
  };
}
