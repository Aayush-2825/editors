"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ActionMenu,
  DataTable,
  ErrorState,
  Initial,
  LoadMore,
  permMenu,
  Section,
  SkeletonRows,
  StatusLabel,
  useToast,
  type DataTableColumn,
  type PermMenuEntry,
} from "@/components/ui";
import {
  api,
  ApiClientError,
  type Perm,
  type WorkspaceInvitationRow,
  type WorkspaceMemberRow,
} from "@/lib/api-client";
import { plural } from "@/lib/hierarchy";
import { offers } from "@/lib/perm";
import { readOnlyReason } from "@/lib/reason-copy";
import { roleLabel } from "@/lib/role-label";
import { isPast, since } from "@/lib/since";
import { fetchAll, PICKER_CAP, useCursorList } from "@/lib/use-cursor-list";
import { useMinWidth } from "@/lib/use-min-width";
import { ChangeRoleDialog, ProjectAccessDialog, RemoveMemberDialog } from "./member-dialogs";
import { clientProblem, membershipBody, type Clients } from "./membership-fields";
import { EMPLOYMENT_LABEL, inviteErrorCopy, isPrivileged, teamErrorCopy } from "./team-copy";
import { WithdrawDialog } from "./withdraw-dialog";

const membersOf = (page: { members: WorkspaceMemberRow[] }) => page.members;

export interface MembersTabProps {
  me: string | undefined;
  perm: Perm | undefined;
  clients: Clients;
  /** After anything about who is here or invited has changed. */
  onChanged: () => void;
}

/** Why the lock holds something back, for who is reading. */
const lockedReason = (perm: Perm | undefined) => readOnlyReason(perm?.actions.includes("view_billing") ?? false);

const clientName = (id: string | null, clients: Clients) => clients?.items.find((client) => client.id === id)?.name;

/** Which invitation, in words: nobody's address is shown, so what tells two apart is whose client, when and by whom. */
function aboutInvitation({ role, clientId, createdAt }: WorkspaceInvitationRow, clients: Clients, inviter: string | undefined) {
  const client = clientName(clientId, clients);
  const sent = new Date(createdAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return `${roleLabel(role)} invitation${client ? ` for ${client}` : ""}, sent ${sent}${inviter ? ` by ${inviter}` : ""}`;
}

/** What somebody sees: their client, and how many of its projects. */
function scopeOf({ clientId, projectIds }: Pick<WorkspaceMemberRow, "clientId" | "projectIds">, clients: Clients) {
  if (clientId === null) return null;
  const name = clientName(clientId, clients);
  return [name, projectIds.length === 0 ? "No projects yet" : plural(projectIds.length, "project")].filter(Boolean).join(" · ");
}

/** A client is a client contact, whatever employment an older row or the seed recorded for them. */
const typeOf = ({ role, employmentType }: Pick<WorkspaceMemberRow, "role" | "employmentType">) =>
  EMPLOYMENT_LABEL[role === "client_reviewer" ? "client_contact" : employmentType];

export function MembersTab({ me, perm, clients, onChanged }: MembersTabProps) {
  const members = useCursorList({
    queryKey: ["team", "members"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listMembers(undefined, { cursor }, signal),
    itemsOf: membersOf,
  });
  const tab = React.useRef<HTMLDivElement>(null);
  return (
    <div ref={tab} className="flex min-w-0 flex-col">
      <PendingInvitations {...{ tab, perm, clients, onChanged }} members={members.items} />
      <Section title="Members" divided>
        {members.error && !members.first ? (
          <ErrorState flat message={teamErrorCopy(members.error, "Could not load the members.")} onRetry={() => void members.reload()} />
        ) : members.loading ? (
          <SkeletonRows />
        ) : (
          <MemberList {...{ me, perm, clients, onChanged }} members={members.items} />
        )}
        {members.hasMore ? <LoadMore flat loading={members.loadingMore} onClick={members.loadMore} /> : null}
      </Section>
    </div>
  );
}

type Asked = { member: WorkspaceMemberRow; what: "role" | "projects" | "remove" };

function MemberList({ me, perm, clients, members, onChanged }: MembersTabProps & { members: WorkspaceMemberRow[] }) {
  const [asked, setAsked] = React.useState<Asked | null>(null);
  const isWide = useMinWidth(768);
  const canGrantPrivileged = offers(perm, "grant_privileged_role");

  const menuOf = (member: WorkspaceMemberRow) => {
    if (member.userId === me || (isPrivileged(member.role) && !canGrantPrivileged)) return null;
    const ask = (label: string, what: Asked["what"]): PermMenuEntry => ({
      label,
      needs: "manage_team",
      onSelect: () => setAsked({ member, what }),
    });
    const menu = permMenu(
      perm,
      [
        ask("Change role", "role"),
        member.clientId !== null && ask("Project access", "projects"),
        // No `needs`: the lock does not hold it back. A studio that cannot pay may still let people go (ARCHITECTURE §5.7).
        offers(perm, "manage_team") && {
          label: "Remove from workspace",
          destructive: true,
          onSelect: () => setAsked({ member, what: "remove" }),
        },
      ],
      lockedReason(perm),
    );
    return menu ? <ActionMenu title={member.name}>{menu}</ActionMenu> : null;
  };

  const columns: DataTableColumn<WorkspaceMemberRow>[] = [
    {
      id: "name",
      header: "Name",
      cell: (member) => (
        <span className="flex min-w-0 items-center gap-2">
          <Initial name={member.name} />
          <span className="truncate font-semibold text-fg-strong">{member.name}</span>
          {member.userId === me ? <span className="shrink-0 text-fg-muted">You</span> : null}
        </span>
      ),
    },
    { id: "role", header: "Role", cell: (member) => roleLabel(member.role) },
    { id: "type", header: "Type", cell: typeOf },
    {
      id: "scope",
      header: "Client and projects",
      cell: (member) => scopeOf(member, clients) ?? <span className="text-fg-muted">Workspace</span>,
    },
    { id: "two-step", header: "Two-step sign-in", cell: (member) => (member.twoFactorEnabled ? "On" : "Off") },
    {
      id: "menu",
      header: "Actions",
      className: "w-22",
      cell: menuOf,
    },
  ];

  const done = { onDone: onChanged, onClose: () => setAsked(null) };
  return (
    <>
      {isWide ? (
        <DataTable caption="Members" columns={columns} rows={members} getRowId={(member) => member.id} />
      ) : (
        <ul aria-label="Members" className="divide-y divide-subtle">
          {members.map((member) => (
            <li key={member.id} className="flex items-center gap-3 py-2">
              <Initial name={member.name} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-body-sm font-semibold text-fg-strong">
                  {member.name}
                  {member.userId === me ? <span className="font-normal text-fg-muted"> You</span> : null}
                </p>
                <p className="truncate text-caption text-fg-secondary">
                  {[roleLabel(member.role), scopeOf(member, clients) ?? typeOf(member)].join(" · ")}
                </p>
              </div>
              {menuOf(member)}
            </li>
          ))}
        </ul>
      )}
      {asked?.what === "role" ? (
        <ChangeRoleDialog member={asked.member} clients={clients} canGrantPrivileged={canGrantPrivileged} {...done} />
      ) : null}
      {asked?.what === "projects" && asked.member.clientId !== null ? (
        <ProjectAccessDialog member={asked.member} clientId={asked.member.clientId} {...done} />
      ) : null}
      {asked?.what === "remove" ? <RemoveMemberDialog member={asked.member} {...done} /> : null}
    </>
  );
}

const fetchInvitations = () =>
  fetchAll(
    (page) => api.listInvitations(undefined, page),
    (page) => page.invitations,
  );

/**
 * An invitation sent again comes back as another one, and the row whose menu had focus goes.
 * Focus then moves to the menu of the row for the same address, or to the first heading of the
 * tab when there is none; not when the reader is somewhere else by then.
 */
function useFocusOnReplacement(tab: React.RefObject<HTMLElement | null>, items: readonly WorkspaceInvitationRow[] | undefined) {
  const rows = React.useRef(new Map<string, HTMLElement>());
  const sent = React.useRef<{ id: string; address: string } | null>(null);
  React.useEffect(() => {
    const old = sent.current;
    const waiting = items?.filter(({ status }) => status === "pending");
    if (!old || !waiting || waiting.some(({ id }) => id === old.id)) return;
    sent.current = null;
    if (document.activeElement !== document.body) return;
    const next = waiting.find(({ email }) => email.toLowerCase() === old.address);
    const button = next && rows.current.get(next.id)?.querySelector("button");
    if (button) return button.focus();
    const heading = tab.current?.querySelector("h2");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus();
  }, [items, tab]);
  const rowRef = (id: string) => (row: HTMLElement | null) => {
    if (row) rows.current.set(id, row);
    else rows.current.delete(id);
  };
  const willBeReplaced = (id: string, address: string) => {
    sent.current = { id, address: address.toLowerCase() };
  };
  return { willBeReplaced, rowRef };
}

/** Who was asked and has not come yet. Nothing at all when nobody is waited for. */
function PendingInvitations({
  tab,
  perm,
  clients,
  members,
  onChanged,
}: Omit<MembersTabProps, "me"> & { tab: React.RefObject<HTMLElement | null>; members: readonly WorkspaceMemberRow[] }) {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const [withdrawing, setWithdrawing] = React.useState<{ id: string; about: string } | null>(null);
  const [sending, setSending] = React.useState<string | null>(null);
  const list = useQuery({ queryKey: ["team", "invitations"], queryFn: fetchInvitations, staleTime: 0 });
  const { willBeReplaced, rowRef } = useFocusOnReplacement(tab, list.data?.items);
  const canGrantPrivileged = offers(perm, "grant_privileged_role");
  const waiting = list.data?.items.filter(({ status }) => status === "pending") ?? [];

  if (list.error && !list.data) {
    return (
      <Section title="Pending invitations">
        <ErrorState flat message={teamErrorCopy(list.error, "Could not load the invitations.")} onRetry={() => void list.refetch()} />
      </Section>
    );
  }
  if (waiting.length === 0 && !list.data?.truncated) return null;

  const copyLink = async (id: string) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/accept-invite?id=${encodeURIComponent(id)}`);
      push({ message: "Link copied.", tone: "success" });
    } catch {
      push({ message: "The link could not be copied.", tone: "urgent" });
    }
  };

  /** The same invitation once more: the server withdraws the old one and mails a new link (ARCHITECTURE §6.6). */
  const sendAgain = async ({ id, email, clientId, ...membership }: WorkspaceInvitationRow) => {
    if (sending) return;
    setSending(id);
    willBeReplaced(id, email);
    try {
      await api.createInvitation({ email, ...membershipBody({ ...membership, clientId: clientId ?? "" }) });
      push({ message: "Invitation sent again.", tone: "success" });
    } catch (error) {
      push({ message: inviteErrorCopy(error, membership.role), tone: "urgent" });
      // What this person may do is not what the page thought.
      if (error instanceof ApiClientError && error.status === 403) {
        void queryClient.invalidateQueries({ queryKey: ["workspace-current"] });
      }
    } finally {
      setSending(null);
      onChanged();
    }
  };

  return (
    <Section title="Pending invitations" count={waiting.length}>
      <ul aria-label="Pending invitations" className="divide-y divide-subtle">
        {waiting.map((invitation) => {
          const mayDecide = canGrantPrivileged || !isPrivileged(invitation.role);
          const inviter = members.find((member) => member.userId === invitation.inviterId)?.name;
          const about = aboutInvitation(invitation, clients, inviter);
          // Its client may have been deleted since; without one the server takes no client reviewer.
          const canSend = clientProblem({ role: invitation.role, clientId: invitation.clientId ?? "" }) === null;
          const menu = permMenu(perm, [
            { label: "Copy link", onSelect: () => void copyLink(invitation.id) },
            mayDecide && canSend && { label: "Send again", needs: "manage_team", onSelect: () => void sendAgain(invitation) },
            mayDecide && {
              label: "Withdraw invitation",
              needs: "manage_team",
              destructive: true,
              onSelect: () => setWithdrawing({ id: invitation.id, about }),
            },
          ], lockedReason(perm));
          return (
            <li key={invitation.id} ref={rowRef(invitation.id)} aria-busy={sending === invitation.id || undefined} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-body-sm font-semibold text-fg-strong">
                  {[roleLabel(invitation.role), scopeOf(invitation, clients)].filter(Boolean).join(" · ")}
                </p>
                <p className="flex flex-wrap items-center gap-x-3 text-caption text-fg-secondary">
                  <span>{`Sent ${since(invitation.createdAt)} ago${inviter ? ` by ${inviter}` : ""}`}</span>
                  {isPast(invitation.expiresAt) ? <StatusLabel status="attention" label="Expired" /> : null}
                </p>
              </div>
              <ActionMenu title={`the ${about}`}>{menu}</ActionMenu>
            </li>
          );
        })}
      </ul>
      {list.data?.truncated ? (
        <p className="text-caption text-fg-muted">{`Only the ${PICKER_CAP} newest invitations were looked through.`}</p>
      ) : null}
      {withdrawing ? (
        <WithdrawDialog {...withdrawing} onDone={onChanged} onClose={() => setWithdrawing(null)} />
      ) : null}
    </Section>
  );
}
