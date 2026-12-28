/**
 * Team chat, and the client's own channel on the portal (CONVERSATIONS-PLAN §2B to §5B).
 * A channel or message the caller may not see is 404. Client responses are built by
 * `clientMessages`, which holds no id of a person and no address.
 */
import type { AppAuth } from "@repo/auth";
import { actorUserId } from "@repo/authz";
import {
  and,
  asc,
  channelMembers,
  channels,
  eq,
  filterAccessibleChatChannels,
  generateId,
  inArray,
  messageReactions,
  messages,
  projectMemberAssignments,
  projects,
  users,
  workspaceMembers,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import {
  canSendDirectMessage,
  createChannelSchema,
  createDmSchema,
  createMessageSchema,
  MENTION_CANDIDATES_LIMIT,
  pinMessageSchema,
  toggleReactionSchema,
  updateMessageSchema,
  type ChatServerEvent,
  type CreateMessageInput,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  channelWire,
  chatMentionCandidates,
  clientMessages,
  editMessage,
  markRead,
  pageMessages,
  readState,
  sendMessage,
  staffMessages,
  type ChannelRow,
  type Person,
} from "../commands/chat.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { requireRequestAuthz, requireWorkspaceAuthz, type RequestAuthz } from "../middleware/authz.js";

export { mentionsPerson } from "../commands/chat.js";

export interface ChatRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  publishChatEvent?: (event: ChatServerEvent) => void | Promise<void>;
}

type MessageRow = typeof messages.$inferSelect;

const channelParams = z.object({ channelId: z.string().min(1) });
const messageParams = z.object({ messageId: z.string().min(1) });
const seqNumber = z.coerce.number().int().min(0).max(2_147_483_647);
const readBody = z.object({ seq: z.number().int().min(0).max(2_147_483_647).optional() }).nullish();
const candidatesQuery = z.object({ q: z.string().trim().max(80).optional() });
const updateChannelSchema = z
  .object({ name: z.string().trim().min(1).max(80).optional(), description: z.string().trim().max(240).nullable().optional() })
  .refine((body) => body.name !== undefined || body.description !== undefined, "Change something.");
const editSchema = updateMessageSchema.extend({ mentions: createMessageSchema.shape.mentions });
const pageShape = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: seqNumber.optional(),
  after: seqNumber.optional(),
  around: seqNumber.optional(),
};
const onePlace = (query: { before?: number; after?: number; around?: number }) => [query.before, query.after, query.around].filter((at) => at !== undefined).length <= 1;
const clientPageQuery = z.object(pageShape).refine(onePlace, "Ask from one place.");
const staffPageQuery = z
  .object({
    ...pageShape,
    q: z.string().trim().min(1).max(200).optional(),
    beforeCreatedAt: z.string().datetime().optional(),
    beforeId: z.string().min(1).optional(),
  })
  .refine(onePlace, "Ask from one place.")
  .superRefine((query, context) => {
    if (Boolean(query.beforeCreatedAt) !== Boolean(query.beforeId)) {
      context.addIssue({ code: "custom", path: ["beforeId"], message: "Both cursor fields are required." });
    }
  });

const messageNotFound = () => new ApiHttpError(404, "MESSAGE_NOT_FOUND", "Message not found.");

/** A message row as the team's write routes have always answered it: never the row itself. */
const messageWire = (row: MessageRow) => ({
  id: row.id,
  workspaceId: row.workspaceId,
  channelId: row.channelId,
  authorUserId: row.authorUserId,
  threadParentId: row.threadParentId,
  body: row.body,
  attachments: [] as never[],
  isPinned: row.isPinned,
  pinnedByUserId: row.pinnedByUserId,
  editedAt: row.editedAt,
  deletedAt: row.deletedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

async function channelRow(repo: ScopedRepository, channelId: string): Promise<ChannelRow> {
  const [channel] = await repo.select().from(channels).where(eq(channels.id, channelId)).limit(1);
  if (!channel) throw new ApiHttpError(404, "NOT_FOUND", "Not found.");
  return channel;
}

/** The message and its channel, once the caller may see them; a deleted one is gone for every write. */
async function liveMessage(authz: RequestAuthz, messageId: string) {
  await authz.authorize({ kind: "message", id: messageId }, "view");
  const [message] = await authz.repo.select().from(messages).where(eq(messages.id, messageId)).limit(1);
  if (!message || message.deletedAt) throw messageNotFound();
  return { message, channel: await channelRow(authz.repo, message.channelId) };
}

/** Names only: an address is never part of a list of people to mention. */
async function candidates(repo: ScopedRepository, channel: ChannelRow, author: Person, q: string | undefined) {
  const start = q?.toLocaleLowerCase() ?? "";
  const list = await chatMentionCandidates(repo, channel, author);
  return {
    candidates: list
      .filter((one) => one.name.toLocaleLowerCase().startsWith(start))
      .slice(0, MENTION_CANDIDATES_LIMIT)
      .map(({ userId, name, role, kind }) => ({ userId, name, ...(author.role === "client_reviewer" ? {} : { role }), kind })),
  };
}

export function createChatRoutes(deps: ChatRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    const publish = async (channel: ChannelRow, event: Omit<ChatServerEvent, "workspaceId" | "channelId">) => {
      if (!deps.publishChatEvent) return;
      // Nothing of a client channel's words travels by the socket: a reader fetches them.
      const { message, ...rest } = event;
      try {
        await deps.publishChatEvent({ ...rest, ...(message && channel.kind !== "client" ? { message } : {}), workspaceId: channel.workspaceId, channelId: channel.id });
      } catch (error) {
        // The database mutation is already committed. Keep its REST response
        // successful so clients do not retry and create duplicate mutations;
        // the connection indicator/backfill path will recover the missed event.
        app.log.error({ err: error }, "Failed to publish chat event; client must backfill.");
      }
    };

    /** A member of the team, with the request's authz. A client gets 403 here. */
    const team = async (request: FastifyRequest) => {
      const member = await requireWorkspaceAuthz(deps, request, "view_studio");
      return { ...member, authz: await requireRequestAuthz(deps, request), author: { userId: member.userId, role: member.role } satisfies Person };
    };

    /** The portal's routes, after the resource has been authorised. Staff have their own. */
    const client = (authz: RequestAuthz): Person => {
      if (authz.actor.kind !== "client") throw new ApiHttpError(403, "FORBIDDEN", "This is the client's side of the chat.");
      return { userId: actorUserId(authz.actor)!, role: "client_reviewer" };
    };

    const send = (authz: RequestAuthz, channel: ChannelRow, author: Person, input: CreateMessageInput) =>
      sendMessage(authz.repo, authz.load, channel, {
        channelId: channel.id,
        author,
        body: input.body,
        threadParentId: input.threadParentId,
        clientMessageId: input.clientMessageId,
        mentions: input.mentions,
        references: input.references,
      });

    const remove = async (authz: RequestAuthz, channel: ChannelRow, message: MessageRow) => {
      const deletedAt = new Date();
      await authz.repo.update(messages).set({ deletedAt, updatedAt: deletedAt }).where(eq(messages.id, message.id));
      await publish(channel, { type: "message.deleted", messageId: message.id, seq: message.seq, mutation: { deletedAt: deletedAt.toISOString() } });
      return { ok: true, id: message.id };
    };

    const react = async (authz: RequestAuthz, channel: ChannelRow, message: MessageRow, userId: string, emoji: string) => {
      const mine = and(eq(messageReactions.messageId, message.id), eq(messageReactions.userId, userId), eq(messageReactions.emoji, emoji));
      const removed = await authz.repo.delete(messageReactions).where(mine).returning({ id: messageReactions.id });
      const added = removed.length === 0;
      if (added) await authz.repo.insert(messageReactions).values({ id: generateId(), messageId: message.id, userId, emoji }).onConflictDoNothing();
      await publish(channel, {
        type: "message.reaction",
        messageId: message.id,
        seq: message.seq,
        // Who reacted is the team's to read; a client channel says only that something changed.
        mutation: channel.kind === "client" ? { emoji, added } : { emoji, userId, added },
      });
      return { added, emoji };
    };

    app.get("/api/v1/workspace/channels", async (request) => {
      const { repo, userId, role, _perm, authz } = await team(request);
      let rows = await repo.select().from(channels).where(eq(channels.isArchived, false)).orderBy(asc(channels.createdAt), asc(channels.id));
      if (rows.length === 0) {
        rows = await repo.insert(channels).values({ id: generateId(), kind: "workspace", name: "general", createdById: userId }).returning();
      }
      const visible = await filterAccessibleChatChannels(repo, { userId, role }, rows);
      const { marks, unread } = await readState(repo, userId, visible.map((channel) => channel.id));
      const policy = await authz.load({ channelIds: visible.map((channel) => channel.id) });
      return {
        channels: visible.map((channel) => ({
          ...channelWire(channel),
          unreadCount: unread.get(channel.id) ?? 0,
          lastSeq: channel.lastSeq,
          lastReadSeq: marks.get(channel.id) ?? 0,
          _perm: authz.allowedActions(policy, { kind: "channel", id: channel.id }),
        })),
        _perm,
      };
    });

    app.post("/api/v1/workspace/channels", { schema: { body: createChannelSchema } }, async (request, reply) => {
      const { repo, userId } = await requireWorkspaceAuthz(deps, request, "manage_channels");
      const body = request.body;
      // A client channel is the company's that the project is of now.
      let company: string | null = null;
      if (body.projectId) {
        const [project] = await repo.select({ id: projects.id, clientId: projects.clientId, deletedAt: projects.deletedAt }).from(projects).where(eq(projects.id, body.projectId)).limit(1);
        if (!project || project.deletedAt) throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        if (body.kind === "client" && !project.clientId) throw new ApiHttpError(422, "PROJECT_HAS_NO_CLIENT", "This project has no client to talk to.");
        if (body.kind === "client") company = project.clientId;
      }
      const [created] = await repo
        .insert(channels)
        .values({
          id: generateId(),
          kind: body.kind,
          name: body.name,
          description: body.description ?? null,
          projectId: body.projectId ?? null,
          clientId: company,
          createdById: userId,
          // One channel per project and company is the client's.
          isDefault: body.kind === "client",
        })
        .onConflictDoNothing()
        .returning();
      if (!created) {
        // An archived one holds that company's only place: making it again opens it, history and all.
        const [reopened] =
          body.kind === "client"
            ? await repo
                .update(channels)
                .set({ isArchived: false, updatedAt: new Date() })
                .where(and(eq(channels.projectId, body.projectId!), eq(channels.kind, "client"), eq(channels.clientId, company!), eq(channels.isDefault, true), eq(channels.isArchived, true)))
                .returning()
            : [];
        if (reopened) return reply.status(200).send({ channel: channelWire(reopened) });
        throw new ApiHttpError(409, "CHANNEL_EXISTS", "This project already has a client channel.");
      }
      return reply.status(201).send({ channel: channelWire(created) });
    });

    app.patch("/api/v1/workspace/channels/:channelId", { schema: { params: channelParams, body: updateChannelSchema } }, async (request) => {
      const { repo, authz } = await team(request);
      const { channelId } = request.params;
      await authz.authorize({ kind: "channel", id: channelId }, "manage_channel");
      const [updated] = await repo.update(channels).set({ ...request.body, updatedAt: new Date() }).where(eq(channels.id, channelId)).returning();
      return { channel: channelWire(updated!) };
    });

    app.post("/api/v1/workspace/channels/:channelId/archive", { schema: { params: channelParams } }, async (request) => {
      const { repo, authz } = await team(request);
      const { channelId } = request.params;
      await authz.authorize({ kind: "channel", id: channelId }, "archive");
      const [updated] = await repo.update(channels).set({ isArchived: true, updatedAt: new Date() }).where(eq(channels.id, channelId)).returning();
      return { channel: channelWire(updated!) };
    });

    app.post("/api/v1/workspace/dms", { schema: { body: createDmSchema } }, async (request, reply) => {
      const { repo, userId, role } = await requireWorkspaceAuthz(deps, request, "send_message");
      const wanted = [...new Set(request.body.userIds ?? [request.body.recipientUserId!])];
      if (wanted.includes(userId)) throw new ApiHttpError(400, "INVALID_RECIPIENT", "Cannot DM yourself.");

      const found = await repo
        .select({ memberId: workspaceMembers.id, userId: workspaceMembers.userId, role: workspaceMembers.role, name: users.name })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(inArray(workspaceMembers.userId, [userId, ...wanted]));
      const byUser = new Map(found.map((member) => [member.userId, member]));
      const everyone = [userId, ...wanted].flatMap((id) => byUser.get(id) ?? []);
      if (everyone.length !== wanted.length + 1) throw new ApiHttpError(404, "MEMBER_NOT_FOUND", "Recipient not in workspace.");

      const assigned = await repo
        .select({ memberId: projectMemberAssignments.memberId, projectId: projectMemberAssignments.projectId })
        .from(projectMemberAssignments)
        .where(inArray(projectMemberAssignments.memberId, everyone.map((member) => member.memberId)));
      const projectsOf = (memberId: string) => new Set(assigned.filter((row) => row.memberId === memberId).map((row) => row.projectId));
      for (const [at, one] of everyone.entries()) {
        for (const two of everyone.slice(at + 1)) {
          const shared = [...projectsOf(one.memberId)].some((projectId) => projectsOf(two.memberId).has(projectId));
          if (!canSendDirectMessage(one.userId === userId ? role : one.role, two.role, shared)) {
            throw new ApiHttpError(403, "DM_POLICY_BLOCKED", "Direct messages between editors/scriptwriters require a shared project.");
          }
        }
      }

      const dmKey = everyone.map((member) => member.userId).sort().join(",");
      const { channel, created } = await repo.transaction(async (tx) => {
        const [made] = await tx
          .insert(channels)
          .values({ id: generateId(), kind: "dm", name: everyone.map((member) => member.name).join(" · ").slice(0, 80), createdById: userId, dmKey })
          .onConflictDoNothing()
          .returning();
        if (made) {
          await tx.insert(channelMembers).values(everyone.map((member) => ({ id: generateId(), channelId: made.id, userId: member.userId })));
          return { channel: made, created: true };
        }
        const [existing] = await tx.select().from(channels).where(eq(channels.dmKey, dmKey)).limit(1);
        // Whoever had left is back in it by opening it again.
        await tx.update(channelMembers).set({ leftAt: null }).where(and(eq(channelMembers.channelId, existing!.id), eq(channelMembers.userId, userId)));
        return { channel: existing!, created: false };
      });
      return reply.status(created ? 201 : 200).send({ channel: channelWire(channel) });
    });

    app.get("/api/v1/workspace/channels/:channelId/messages", { schema: { params: channelParams, querystring: staffPageQuery } }, async (request) => {
      const { repo, userId, authz } = await team(request);
      const { channelId } = request.params;
      await authz.authorize({ kind: "channel", id: channelId }, "view");
      const channel = await channelRow(repo, channelId);
      const { rows, hasMore } = await pageMessages(repo, channel.id, request.query);
      const oldest = rows[0];
      return {
        channel: channelWire(channel),
        messages: await staffMessages(repo, authz.load, userId, rows),
        hasMore,
        nextCursor: oldest ? { createdAt: oldest.createdAt.toISOString(), id: oldest.id } : null,
      };
    });

    app.get("/api/v1/workspace/channels/:channelId/mention-candidates", { schema: { params: channelParams, querystring: candidatesQuery } }, async (request) => {
      const { repo, author, authz } = await team(request);
      const { channelId } = request.params;
      await authz.authorize({ kind: "channel", id: channelId }, "post");
      return candidates(repo, await channelRow(repo, channelId), author, request.query.q);
    });

    app.post("/api/v1/workspace/channels/:channelId/read", { schema: { params: channelParams, body: readBody } }, async (request) => {
      const { repo, userId, authz } = await team(request);
      const { channelId } = request.params;
      await authz.authorize({ kind: "channel", id: channelId }, "view");
      const channel = await channelRow(repo, channelId);
      return { ok: true, ...(await markRead(repo, channel, userId, request.body?.seq)) };
    });

    app.post("/api/v1/workspace/channels/:channelId/messages", { schema: { params: channelParams, body: createMessageSchema } }, async (request, reply) => {
      await requireWorkspaceAuthz(deps, request, "send_message");
      const { repo, name, userId, author, authz } = await team(request);
      const { channelId } = request.params;
      await authz.authorize({ kind: "channel", id: channelId }, "post");
      const channel = await channelRow(repo, channelId);
      const sent = await send(authz, channel, author, request.body);
      const shown = (await staffMessages(repo, authz.load, userId, [sent.row]))[0]!;
      const wire = {
        ...messageWire(sent.row),
        authorName: name,
        reactions: shown.reactions,
        replyCount: shown.replyCount,
        seq: sent.row.seq,
        ...(shown.mentions ? { mentions: shown.mentions } : {}),
      };
      // What a reference shows is judged for each reader, so it goes only to the sender.
      const own = { ...wire, ...(shown.references ? { references: shown.references } : {}) };
      if (!sent.created) return reply.status(200).send({ message: own });
      await publish(channel, { type: "message.created", messageId: sent.row.id, threadParentId: sent.row.threadParentId ?? null, seq: sent.row.seq, message: wire });
      return reply.status(201).send({ message: own });
    });

    app.patch("/api/v1/workspace/messages/:messageId", { schema: { params: messageParams, body: editSchema } }, async (request) => {
      await requireWorkspaceAuthz(deps, request, "send_message");
      const { author, name, authz } = await team(request);
      const { message, channel } = await liveMessage(authz, request.params.messageId);
      await authz.authorize({ kind: "message", id: message.id }, "edit_message");
      const { row, mentions } = await editMessage(authz.repo, channel, message, author, request.body);
      await publish(channel, { type: "message.updated", messageId: row.id, seq: row.seq, message: { ...messageWire(row), authorName: name } });
      return { message: { ...messageWire(row), seq: row.seq, ...(mentions.length > 0 ? { mentions } : {}) } };
    });

    app.delete("/api/v1/workspace/messages/:messageId", { schema: { params: messageParams } }, async (request) => {
      await requireWorkspaceAuthz(deps, request, "send_message");
      const { authz } = await team(request);
      const { message, channel } = await liveMessage(authz, request.params.messageId);
      await authz.authorize({ kind: "message", id: message.id }, "delete_message");
      return remove(authz, channel, message);
    });

    app.post("/api/v1/workspace/messages/:messageId/reactions", { schema: { params: messageParams, body: toggleReactionSchema } }, async (request) => {
      await requireWorkspaceAuthz(deps, request, "send_message");
      const { userId, authz } = await team(request);
      const { message, channel } = await liveMessage(authz, request.params.messageId);
      await authz.authorize({ kind: "message", id: message.id }, "react");
      return react(authz, channel, message, userId, request.body.emoji);
    });

    app.patch("/api/v1/workspace/messages/:messageId/pin", { schema: { params: messageParams, body: pinMessageSchema } }, async (request) => {
      await requireWorkspaceAuthz(deps, request, "moderate_messages");
      const { userId, authz } = await team(request);
      const { message, channel } = await liveMessage(authz, request.params.messageId);
      await authz.authorize({ kind: "message", id: message.id }, "pin_message");
      const [updated] = await authz.repo
        .update(messages)
        .set({ isPinned: request.body.pinned, pinnedByUserId: request.body.pinned ? userId : null, updatedAt: new Date() })
        .where(eq(messages.id, message.id))
        .returning();
      await publish(channel, { type: "message.pinned", messageId: message.id, seq: message.seq, mutation: { isPinned: updated!.isPinned, pinnedByUserId: updated!.pinnedByUserId } });
      return { message: { ...messageWire(updated!), seq: updated!.seq } };
    });

    // ---- The portal: the client's channels and nothing of the team's (§3B). ----

    app.get("/api/v1/workspace/portal/channels", async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo, actor } = authz;
      await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "view");
      if (actor.kind !== "client") return { channels: [] };
      const userId = actorUserId(actor)!;
      const rows = await repo
        .select()
        .from(channels)
        .where(and(eq(channels.kind, "client"), eq(channels.isArchived, false)))
        .orderBy(asc(channels.createdAt), asc(channels.id));
      const visible = await filterAccessibleChatChannels(repo, { userId, role: "client_reviewer" }, rows);
      const { marks, unread } = await readState(repo, userId, visible.map((channel) => channel.id));
      return {
        channels: visible.map((channel) => ({
          id: channel.id,
          name: channel.name,
          description: channel.description,
          projectId: channel.projectId,
          unreadCount: unread.get(channel.id) ?? 0,
          lastSeq: channel.lastSeq,
          lastReadSeq: marks.get(channel.id) ?? 0,
        })),
      };
    });

    app.get("/api/v1/workspace/portal/channels/:channelId/messages", { schema: { params: channelParams, querystring: clientPageQuery } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { channelId } = request.params;
      await authz.authorize({ kind: "channel", id: channelId }, "view");
      const reader = client(authz);
      const channel = await channelRow(authz.repo, channelId);
      const { rows, hasMore } = await pageMessages(authz.repo, channel.id, request.query);
      return { messages: await clientMessages(authz.repo, channel, reader.userId, rows), hasMore };
    });

    app.get("/api/v1/workspace/portal/channels/:channelId/mention-candidates", { schema: { params: channelParams, querystring: candidatesQuery } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { channelId } = request.params;
      await authz.authorize({ kind: "channel", id: channelId }, "post");
      const author = client(authz);
      return candidates(authz.repo, await channelRow(authz.repo, channelId), author, request.query.q);
    });

    app.post("/api/v1/workspace/portal/channels/:channelId/read", { schema: { params: channelParams, body: readBody } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { channelId } = request.params;
      await authz.authorize({ kind: "channel", id: channelId }, "view");
      const reader = client(authz);
      const channel = await channelRow(authz.repo, channelId);
      return { ok: true, ...(await markRead(authz.repo, channel, reader.userId, request.body?.seq)) };
    });

    app.post("/api/v1/workspace/portal/channels/:channelId/messages", { schema: { params: channelParams, body: createMessageSchema } }, async (request, reply) => {
      const authz = await requireRequestAuthz(deps, request);
      const { channelId } = request.params;
      await authz.authorize({ kind: "channel", id: channelId }, "post");
      const author = client(authz);
      const channel = await channelRow(authz.repo, channelId);
      const sent = await send(authz, channel, author, request.body);
      const [message] = await clientMessages(authz.repo, channel, author.userId, [sent.row]);
      if (sent.created) await publish(channel, { type: "message.created", messageId: sent.row.id, threadParentId: sent.row.threadParentId ?? null, seq: sent.row.seq });
      return reply.status(sent.created ? 201 : 200).send({ message });
    });

    app.patch("/api/v1/workspace/portal/messages/:messageId", { schema: { params: messageParams, body: editSchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { message, channel } = await liveMessage(authz, request.params.messageId);
      await authz.authorize({ kind: "message", id: message.id }, "edit_message");
      const author = client(authz);
      const { row } = await editMessage(authz.repo, channel, message, author, request.body);
      await publish(channel, { type: "message.updated", messageId: row.id, seq: row.seq });
      const [shown] = await clientMessages(authz.repo, channel, author.userId, [row]);
      return { message: shown };
    });

    app.delete("/api/v1/workspace/portal/messages/:messageId", { schema: { params: messageParams } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { message, channel } = await liveMessage(authz, request.params.messageId);
      await authz.authorize({ kind: "message", id: message.id }, "delete_message");
      client(authz);
      return remove(authz, channel, message);
    });

    app.post("/api/v1/workspace/portal/messages/:messageId/reactions", { schema: { params: messageParams, body: toggleReactionSchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { message, channel } = await liveMessage(authz, request.params.messageId);
      await authz.authorize({ kind: "message", id: message.id }, "react");
      const { userId } = client(authz);
      return react(authz, channel, message, userId, request.body.emoji);
    });
  };
}
