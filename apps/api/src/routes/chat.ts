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
  desc,
  eq,
  generateId,
  ilike,
  inArray,
  isNull,
  lt,
  messageReactions,
  messages,
  ne,
  or,
  projectMemberAssignments,
  projects,
  sql,
  users,
  workspaceMembers,
  canUserAccessChatChannel,
  type ChatChannelAccessTarget,
  type Database,
  createRepository,
  type ScopedRepository,
} from "@repo/db";
import {
  canAccessWorkspaceChat,
  canManageChannels,
  canModerateMessage,
  canPinMessages,
  canSendDirectMessage,
  createChannelSchema,
  createDmSchema,
  createMessageSchema,
  INTERNAL_TENANT_ROLES,
  pinMessageSchema,
  toggleReactionSchema,
  updateMessageSchema,
  type ChatServerEvent,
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
import type { NotificationService } from "../services/notifications.js";

export interface ChatRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  publishChatEvent?: (event: ChatServerEvent) => void | Promise<void>;
  notificationService?: NotificationService;
}

const CHAT_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

const requireChatChannelAccess = async (
  repo: ScopedRepository,
  userId: string,
  context: { role: WorkspaceRole | null | undefined; isPlatformAdmin: boolean },
  channel: ChatChannelAccessTarget,
) => {
  if (
    !(await canUserAccessChatChannel(
      repo,
      {
        userId,
        role: context.role,
        isPlatformAdmin: context.isPlatformAdmin,
      },
      channel,
    ))
  ) {
    throw new ApiHttpError(403, "FORBIDDEN", "Chat channel access denied.");
  }
};

const requireMessageChannelAccess = async (
  repo: ScopedRepository,
  userId: string,
  context: { workspaceId: string; role: WorkspaceRole | null | undefined; isPlatformAdmin: boolean },
  channelId: string,
) => {
  const [channel] = await repo
    .select()
    .from(channels)
    .where(
      and(
        eq(channels.id, channelId),
        eq(channels.workspaceId, context.workspaceId),
      ),
    )
    .limit(1);
  if (!channel) {
    throw new ApiHttpError(404, "CHANNEL_NOT_FOUND", "Channel not found.");
  }
  await requireChatChannelAccess(repo, userId, context, channel);
};

export function createChatRoutes(deps: ChatRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  return async (app) => {
    const publishChatEvent = async (event: ChatServerEvent) => {
      if (!deps.publishChatEvent) return;
      try {
        await deps.publishChatEvent(event);
      } catch (error) {
        // The database mutation is already committed. Keep its REST response
        // successful so clients do not retry and create duplicate mutations;
        // the connection indicator/backfill path will recover the missed event.
        app.log.error({ err: error }, "Failed to publish chat event; client must backfill.");
      }
    };
    app.get("/api/v1/workspace/channels", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, CHAT_ROLES);
      if (!canAccessWorkspaceChat(ctx.role) && !ctx.isPlatformAdmin) {
        throw new ApiHttpError(403, "FORBIDDEN", "Chat access denied.");
      }

      let rows = await repo
        .select()
        .from(channels)
        .where(
          and(
            eq(channels.workspaceId, ctx.workspaceId),
            eq(channels.isArchived, false),
          ),
        )
        .orderBy(asc(channels.createdAt));

      if (rows.length === 0) {
        const defaultId = generateId();
        const [created] = await repo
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

      const visible: typeof rows = [];
      for (const channel of rows) {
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
          visible.push(channel);
        }
      }

      const unreadByChannel = new Map<string, number>();
      if (visible.length > 0) {
        const unreadRows = await repo
          .select({
            channelId: messages.channelId,
            unreadCount: sql<number>`count(*)::int`,
          })
          .from(messages)
          .leftJoin(
            channelMembers,
            and(
              eq(channelMembers.channelId, messages.channelId),
              eq(channelMembers.userId, actor.userId),
            ),
          )
          .where(
            and(
              eq(messages.workspaceId, ctx.workspaceId),
              isNull(messages.deletedAt),
              ne(messages.authorUserId, actor.userId),
              sql`${messages.createdAt} > coalesce(${channelMembers.lastReadAt}, to_timestamp(0))`,
            ),
          )
          .groupBy(messages.channelId);
        for (const row of unreadRows) {
          unreadByChannel.set(row.channelId, Number(row.unreadCount));
        }
      }

      return {
        channels: visible.map((channel) => ({
          ...channel,
          unreadCount: unreadByChannel.get(channel.id) ?? 0,
        })),
      };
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
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, CHAT_ROLES);

        const body = request.body;
        if (!canManageChannels(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only owners and project managers can create workspace or project channels.",
          );
        }

        if (body.projectId) {
          const [proj] = await repo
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

        const [created] = await repo
          .insert(channels)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            kind: body.kind,
            name: body.name,
            description: body.description ?? null,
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
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, CHAT_ROLES);

        const { recipientUserId } = request.body;
        if (recipientUserId === actor.userId) {
          throw new ApiHttpError(400, "INVALID_RECIPIENT", "Cannot DM yourself.");
        }

        const [recipient] = await repo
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

        const [senderMember] = await repo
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
          const senderProj = await repo
            .select({ projectId: projectMemberAssignments.projectId })
            .from(projectMemberAssignments)
            .where(eq(projectMemberAssignments.memberId, senderMember.id));
          const recipProj = await repo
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
        const existingDms = await repo
          .select()
          .from(channels)
          .where(
            and(
              eq(channels.workspaceId, ctx.workspaceId),
              eq(channels.kind, "dm"),
            ),
          );

        for (const dm of existingDms) {
          const mems = await repo
            .select({ userId: channelMembers.userId })
            .from(channelMembers)
            .where(eq(channelMembers.channelId, dm.id));
          const ids = new Set(mems.map((m) => m.userId));
          if (ids.size === 2 && ids.has(actor.userId) && ids.has(recipientUserId)) {
            return reply.status(200).send({ channel: dm });
          }
        }

        const channelId = generateId();
        const created = await repo.transaction(async (tx) => {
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
          querystring: z
            .object({
              q: z.string().trim().min(1).max(200).optional(),
              limit: z.coerce.number().int().min(1).max(100).default(50),
              beforeCreatedAt: z.string().datetime().optional(),
              beforeId: z.string().min(1).optional(),
            })
            .superRefine((query, context) => {
              if (Boolean(query.beforeCreatedAt) !== Boolean(query.beforeId)) {
                context.addIssue({
                  code: "custom",
                  path: ["beforeId"],
                  message: "Both cursor fields are required.",
                });
              }
            }),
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
        requireWorkspaceMember(ctx, CHAT_ROLES);

        const [chan] = await repo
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

        await requireChatChannelAccess(repo, actor.userId, ctx, chan);

        const conditions = [
          eq(messages.channelId, chan.id),
          eq(messages.workspaceId, ctx.workspaceId),
          isNull(messages.deletedAt),
        ];
        if (request.query.q) {
          const searchText = request.query.q.replace(/[\\%_]/g, "\\$&");
          conditions.push(ilike(messages.body, `%${searchText}%`));
        }
        if (request.query.beforeCreatedAt && request.query.beforeId) {
          const cursorDate = new Date(request.query.beforeCreatedAt);
          conditions.push(
            or(
              lt(messages.createdAt, cursorDate),
              and(
                eq(messages.createdAt, cursorDate),
                lt(messages.id, request.query.beforeId),
              ),
            )!,
          );
        }

        const rows = await repo
          .select({
            id: messages.id,
            channelId: messages.channelId,
            authorUserId: messages.authorUserId,
            authorName: users.name,
            threadParentId: messages.threadParentId,
            body: messages.body,
            attachments: messages.attachments,
            isPinned: messages.isPinned,
            editedAt: messages.editedAt,
            createdAt: messages.createdAt,
          })
          .from(messages)
          .innerJoin(users, eq(messages.authorUserId, users.id))
          .where(and(...conditions))
          .orderBy(desc(messages.createdAt), desc(messages.id))
          .limit(request.query.limit + 1);
        const hasMore = rows.length > request.query.limit;
        const pageRows = rows.slice(0, request.query.limit).reverse();

        const messageIds = pageRows.map((r) => r.id);
        const reactionRows =
          messageIds.length > 0
            ? await repo
                .select({
                  messageId: messageReactions.messageId,
                  userId: messageReactions.userId,
                  emoji: messageReactions.emoji,
                })
                .from(messageReactions)
                .where(inArray(messageReactions.messageId, messageIds))
            : [];

        const reactionsByMsg = new Map<
          string,
          Map<string, { count: number; reactedByMe: boolean }>
        >();
        for (const r of reactionRows) {
          let emojiMap = reactionsByMsg.get(r.messageId);
          if (!emojiMap) {
            emojiMap = new Map();
            reactionsByMsg.set(r.messageId, emojiMap);
          }
          const existing = emojiMap.get(r.emoji) ?? {
            count: 0,
            reactedByMe: false,
          };
          existing.count += 1;
          if (r.userId === actor.userId) existing.reactedByMe = true;
          emojiMap.set(r.emoji, existing);
        }

        const replyCountByParent = new Map<string, number>();
        const parentIds = pageRows.map((r) => r.id);
        if (parentIds.length > 0) {
          const replyRows = await repo
            .select({
              threadParentId: messages.threadParentId,
              replyCount: sql<number>`count(*)::int`,
            })
            .from(messages)
            .where(
              and(
                eq(messages.workspaceId, ctx.workspaceId),
                eq(messages.channelId, chan.id),
                inArray(messages.threadParentId, parentIds),
                isNull(messages.deletedAt),
              ),
            )
            .groupBy(messages.threadParentId);
          for (const row of replyRows) {
            if (row.threadParentId) {
              replyCountByParent.set(row.threadParentId, Number(row.replyCount));
            }
          }
        }

        const enriched = pageRows.map((r) => {
          const emojiMap = reactionsByMsg.get(r.id);
          const reactions = emojiMap
            ? Array.from(emojiMap.entries()).map(([emoji, info]) => ({
                emoji,
                count: info.count,
                reactedByMe: info.reactedByMe,
              }))
            : [];
          return {
            ...r,
            reactions,
            replyCount: replyCountByParent.get(r.id) ?? 0,
          };
        });

        const oldestMessage = pageRows[0];
        return {
          channel: chan,
          messages: enriched,
          hasMore,
          nextCursor: oldestMessage
            ? {
                createdAt: oldestMessage.createdAt.toISOString(),
                id: oldestMessage.id,
              }
            : null,
        };
      },
    );

    app.post(
      "/api/v1/workspace/channels/:channelId/read",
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
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, CHAT_ROLES);

        const [chan] = await repo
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
        await requireChatChannelAccess(repo, actor.userId, ctx, chan);

        const now = new Date();
        await repo
          .insert(channelMembers)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            channelId: chan.id,
            userId: actor.userId,
            lastReadAt: now,
          })
          .onConflictDoUpdate({
            target: [channelMembers.channelId, channelMembers.userId],
            set: { lastReadAt: now },
          });

        return { ok: true, lastReadAt: now.toISOString() };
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
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx, CHAT_ROLES);

        const [chan] = await repo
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

        await requireChatChannelAccess(repo, actor.userId, ctx, chan);

        if (request.body.threadParentId) {
          const [parent] = await repo
            .select({ id: messages.id })
            .from(messages)
            .where(
              and(
                eq(messages.id, request.body.threadParentId),
                eq(messages.channelId, chan.id),
                eq(messages.workspaceId, ctx.workspaceId),
                isNull(messages.deletedAt),
              ),
            )
            .limit(1);
          if (!parent) {
            throw new ApiHttpError(
              404,
              "THREAD_PARENT_NOT_FOUND",
              "The parent message is not available in this channel.",
            );
          }
        }

        const [created] = await repo
          .insert(messages)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            channelId: chan.id,
            authorUserId: actor.userId,
            threadParentId: request.body.threadParentId ?? null,
            body: request.body.body,
            attachments: request.body.attachments ?? [],
          })
          .returning();
        if (!created) {
          throw new ApiHttpError(500, "MESSAGE_CREATE_FAILED", "Could not send message.");
        }

        // Notify DM recipients or @mentioned workspace members
        if (chan.kind === "dm") {
          const peers = await repo
            .select({
              userId: channelMembers.userId,
              email: users.email,
              name: users.name,
            })
            .from(channelMembers)
            .innerJoin(users, eq(channelMembers.userId, users.id))
            .where(eq(channelMembers.channelId, chan.id));
          for (const peer of peers) {
            if (peer.userId === actor.userId) continue;
            await deps.notificationService?.notify({
              workspaceId: ctx.workspaceId,
              userId: peer.userId,
              type: "dm",
              title: `New message from ${actor.name}`,
              body: request.body.body.slice(0, 140),
              linkUrl: `/chat?channelId=${encodeURIComponent(chan.id)}`,
              recipientEmail: peer.email,
              recipientName: peer.name,
              dedupeKey: undefined,
            });
          }
        } else if (request.body.body.includes("@")) {
          const members = await repo
            .select({
              userId: workspaceMembers.userId,
              role: workspaceMembers.role,
              name: users.name,
              email: users.email,
            })
            .from(workspaceMembers)
            .innerJoin(users, eq(workspaceMembers.userId, users.id))
            .where(eq(workspaceMembers.workspaceId, ctx.workspaceId));

          const lowerBody = request.body.body.toLowerCase();
          for (const mem of members) {
            if (mem.userId === actor.userId) continue;
            if (!canAccessWorkspaceChat(mem.role)) continue;
            const first = (mem.name.split(" ")[0] ?? mem.name).toLowerCase();
            if (
              lowerBody.includes(`@${mem.name.toLowerCase()}`) ||
              (first.length >= 2 && lowerBody.includes(`@${first}`))
            ) {
              await deps.notificationService?.notify({
                workspaceId: ctx.workspaceId,
                userId: mem.userId,
                type: "mention",
                title: `${actor.name} mentioned you in #${chan.name}`,
                body: request.body.body.slice(0, 140),
                linkUrl: `/chat?channelId=${encodeURIComponent(chan.id)}`,
                recipientEmail: mem.email,
                recipientName: mem.name,
              });
            }
          }
        }

        const responseMessage = {
          ...created,
          authorName: actor.name,
          reactions: [],
          replyCount: 0,
        };
        await publishChatEvent({
          type: "message.created",
          workspaceId: ctx.workspaceId,
          channelId: chan.id,
          messageId: created.id,
          threadParentId: created.threadParentId ?? null,
          message: responseMessage as unknown as Record<string, unknown>,
        });

        return reply.status(201).send({ message: responseMessage });
      },
    );
    app.patch(
      "/api/v1/workspace/messages/:messageId",
      {
        schema: {
          params: z.object({ messageId: z.string().min(1) }),
          body: updateMessageSchema,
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
        requireActiveWritableWorkspace(ctx, CHAT_ROLES);

        const [existing] = await repo
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.id, request.params.messageId),
              eq(messages.workspaceId, ctx.workspaceId),
              isNull(messages.deletedAt),
            ),
          )
          .limit(1);
        if (!existing) {
          throw new ApiHttpError(404, "MESSAGE_NOT_FOUND", "Message not found.");
        }
        await requireMessageChannelAccess(
          repo,
          actor.userId,
          ctx,
          existing.channelId,
        );
        if (existing.authorUserId !== actor.userId) {
          throw new ApiHttpError(403, "FORBIDDEN", "You can only edit your own messages.");
        }

        const [updated] = await repo
          .update(messages)
          .set({
            body: request.body.body,
            editedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(messages.id, existing.id))
          .returning();

        if (!updated) {
          throw new ApiHttpError(404, "MESSAGE_NOT_FOUND", "Message not found.");
        }

        await publishChatEvent({
          type: "message.updated",
          workspaceId: ctx.workspaceId,
          channelId: existing.channelId,
          messageId: updated.id,
          message: { ...updated, authorName: actor.name },
        });

        return { message: updated };
      },
    );

    app.delete(
      "/api/v1/workspace/messages/:messageId",
      {
        schema: {
          params: z.object({ messageId: z.string().min(1) }),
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
        requireActiveWritableWorkspace(ctx, CHAT_ROLES);

        const [existing] = await repo
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.id, request.params.messageId),
              eq(messages.workspaceId, ctx.workspaceId),
              isNull(messages.deletedAt),
            ),
          )
          .limit(1);
        if (!existing) {
          throw new ApiHttpError(404, "MESSAGE_NOT_FOUND", "Message not found.");
        }
        await requireMessageChannelAccess(
          repo,
          actor.userId,
          ctx,
          existing.channelId,
        );
        if (
          !canModerateMessage(
            ctx.role,
            ctx.isPlatformAdmin,
            existing.authorUserId === actor.userId,
          )
        ) {
          throw new ApiHttpError(403, "FORBIDDEN", "Cannot delete another member's message.");
        }

        const deletedAt = new Date();
        await repo
          .update(messages)
          .set({ deletedAt, updatedAt: deletedAt })
          .where(eq(messages.id, existing.id));

        await publishChatEvent({
          type: "message.deleted",
          workspaceId: ctx.workspaceId,
          channelId: existing.channelId,
          messageId: existing.id,
          mutation: { deletedAt: deletedAt.toISOString() },
        });

        return { ok: true, id: existing.id };
      },
    );

    app.post(
      "/api/v1/workspace/messages/:messageId/reactions",
      {
        schema: {
          params: z.object({ messageId: z.string().min(1) }),
          body: toggleReactionSchema,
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
        requireActiveWritableWorkspace(ctx, CHAT_ROLES);

        const [existingMsg] = await repo
          .select({ id: messages.id, channelId: messages.channelId })
          .from(messages)
          .where(
            and(
              eq(messages.id, request.params.messageId),
              eq(messages.workspaceId, ctx.workspaceId),
              isNull(messages.deletedAt),
            ),
          )
          .limit(1);
        if (!existingMsg) {
          throw new ApiHttpError(404, "MESSAGE_NOT_FOUND", "Message not found.");
        }
        await requireMessageChannelAccess(
          repo,
          actor.userId,
          ctx,
          existingMsg.channelId,
        );

        const [existingReaction] = await repo
          .select({ id: messageReactions.id })
          .from(messageReactions)
          .where(
            and(
              eq(messageReactions.messageId, existingMsg.id),
              eq(messageReactions.userId, actor.userId),
              eq(messageReactions.emoji, request.body.emoji),
            ),
          )
          .limit(1);

        if (existingReaction) {
          await repo
            .delete(messageReactions)
            .where(eq(messageReactions.id, existingReaction.id));
          await publishChatEvent({
            type: "message.reaction",
            workspaceId: ctx.workspaceId,
            channelId: existingMsg.channelId,
            messageId: existingMsg.id,
            mutation: { emoji: request.body.emoji, userId: actor.userId, added: false },
          });
          return { added: false, emoji: request.body.emoji };
        }

        await repo.insert(messageReactions).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          messageId: existingMsg.id,
          userId: actor.userId,
          emoji: request.body.emoji,
        });
        await publishChatEvent({
          type: "message.reaction",
          workspaceId: ctx.workspaceId,
          channelId: existingMsg.channelId,
          messageId: existingMsg.id,
          mutation: { emoji: request.body.emoji, userId: actor.userId, added: true },
        });
        return { added: true, emoji: request.body.emoji };
      },
    );

    app.patch(
      "/api/v1/workspace/messages/:messageId/pin",
      {
        schema: {
          params: z.object({ messageId: z.string().min(1) }),
          body: pinMessageSchema,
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
        requireActiveWritableWorkspace(ctx, CHAT_ROLES);
        if (!canPinMessages(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only owners and project managers can pin messages.",
          );
        }

        const [existing] = await repo
          .select({ channelId: messages.channelId })
          .from(messages)
          .where(
            and(
              eq(messages.id, request.params.messageId),
              eq(messages.workspaceId, ctx.workspaceId),
              isNull(messages.deletedAt),
            ),
          )
          .limit(1);
        if (!existing) {
          throw new ApiHttpError(404, "MESSAGE_NOT_FOUND", "Message not found.");
        }
        await requireMessageChannelAccess(
          repo,
          actor.userId,
          ctx,
          existing.channelId,
        );

        const [updated] = await repo
          .update(messages)
          .set({
            isPinned: request.body.pinned,
            pinnedByUserId: request.body.pinned ? actor.userId : null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(messages.id, request.params.messageId),
              eq(messages.workspaceId, ctx.workspaceId),
              isNull(messages.deletedAt),
            ),
          )
          .returning();
        if (!updated) {
          throw new ApiHttpError(404, "MESSAGE_NOT_FOUND", "Message not found.");
        }
        await publishChatEvent({
          type: "message.pinned",
          workspaceId: ctx.workspaceId,
          channelId: existing.channelId,
          messageId: updated.id,
          mutation: {
            isPinned: updated.isPinned,
            pinnedByUserId: updated.pinnedByUserId,
          },
        });
        return { message: updated };
      },
    );
  };
}
