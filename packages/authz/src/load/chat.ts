/** Channels and messages for `loadPolicyContext` (CONVERSATIONS-PLAN §3B): sent only when one is asked about. */
import { and, channelMembers, channels, eq, inArray, isNull, messages, projects, type ScopedRepository } from "@repo/db";
import type { ChannelFacts, MessageFacts, ProjectFacts } from "../policy-context.js";

export async function loadChat(
  repo: ScopedRepository,
  refs: { readonly channelIds: readonly string[]; readonly messageIds: readonly string[]; readonly userId: string | null },
  projectFacts: Map<string, ProjectFacts>,
) {
  const channelFacts = new Map<string, ChannelFacts>();
  const messageFacts = new Map<string, MessageFacts>();
  // A guest has no chat.
  if (refs.userId === null || (refs.channelIds.length === 0 && refs.messageIds.length === 0)) return { channels: channelFacts, messages: messageFacts };

  const messageRows =
    refs.messageIds.length === 0
      ? []
      : await repo
          .select({ id: messages.id, channelId: messages.channelId, authorUserId: messages.authorUserId, deletedAt: messages.deletedAt })
          .from(messages)
          .where(inArray(messages.id, [...refs.messageIds]));
  for (const { deletedAt, ...row } of messageRows) messageFacts.set(row.id, { ...row, deleted: deletedAt !== null });

  const wanted = [...new Set([...refs.channelIds, ...messageRows.map((row) => row.channelId)])];
  const rows =
    wanted.length === 0
      ? []
      : await repo
          .select({
            id: channels.id,
            kind: channels.kind,
            projectId: channels.projectId,
            isArchived: channels.isArchived,
            channelClientId: channels.clientId,
            clientId: projects.clientId,
            projectStatus: projects.status,
            projectDeletedAt: projects.deletedAt,
            memberRowId: channelMembers.id,
          })
          .from(channels)
          .leftJoin(projects, eq(projects.id, channels.projectId))
          .leftJoin(channelMembers, and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, refs.userId), isNull(channelMembers.leftAt)))
          .where(inArray(channels.id, wanted));
  for (const row of rows) {
    // A channel goes with its project.
    if (row.projectId !== null && row.projectDeletedAt !== null) continue;
    if (row.projectId !== null) projectFacts.set(row.projectId, { id: row.projectId, clientId: row.clientId });
    channelFacts.set(row.id, {
      id: row.id,
      kind: row.kind,
      projectId: row.projectId,
      clientId: row.channelClientId,
      isArchived: row.isArchived,
      projectArchived: row.projectStatus === "archived",
      isMember: row.memberRowId !== null,
    });
  }
  return { channels: channelFacts, messages: messageFacts };
}
