"use client";

import * as React from "react";
import { useWorkspaceSession } from "@/components/providers";
import { Button, ErrorState, LoadMore, SkeletonRows, useToast } from "@/components/ui";
import { Initial } from "@/components/ui/initial";
import { api, type Perm, type ProjectMemberRow } from "@/lib/api-client";
import { locked, offers } from "@/lib/perm";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { roleLabel } from "@/lib/role-label";
import { useCursorList } from "@/lib/use-cursor-list";

const membersOf = (page: { members: ProjectMemberRow[] }) => page.members;
const isInProject = (member: ProjectMemberRow) =>
  member.role === "client_reviewer" ? member.hasProjectAccess : member.isAssignedToProject;

export interface ProjectMembersPanelProps {
  projectId: string;
  /** Of the project: `manage_access` lets one change who is in it. */
  perm: Perm | undefined;
  /** After someone was let in or taken out. */
  onChanged?: () => void;
}

/** Who is in the project, and the clients who see it in their portal. */
export function ProjectMembersPanel({ projectId, perm, onChanged }: ProjectMembersPanelProps) {
  const isOwner = useWorkspaceSession()?.currentWorkspace?._perm?.actions.includes("view_billing") ?? false;
  const { push } = useToast();
  const [saving, setSaving] = React.useState<string | null>(null);
  const list = useCursorList({
    queryKey: ["project-members", projectId],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) =>
      api.listProjectMembers(projectId, undefined, { cursor }, signal),
    itemsOf: membersOf,
  });
  if (list.error && !list.first) {
    return <ErrorState flat message="Could not load project members." onRetry={() => void list.reload()} />;
  }
  if (list.loading) return <SkeletonRows />;

  const canManage = offers(perm, "manage_access");
  const disabledReason = locked(perm, "manage_access") ? readOnlyReason(isOwner) : undefined;

  // The answer has the whole studio in it, which is for whoever can add someone.
  const shown = canManage ? list.items : list.items.filter(isInProject);

  const toggle = async (member: ProjectMemberRow) => {
    const isClient = member.role === "client_reviewer";
    const isIn = isInProject(member);
    setSaving(member.id);
    try {
      if (isClient) await api.updateProjectClientAccess(projectId, member.id, !isIn);
      else await api.updateProjectMemberAssignment(projectId, { memberId: member.id, assigned: !isIn });
      push({
        message: isIn ? `${member.name} was removed from this project.` : `${member.name} was added to this project.`,
        tone: "success",
      });
      onChanged?.();
    } catch (error) {
      push({ message: errorCopy(error, "Could not change who is in this project."), tone: "urgent" });
    } finally {
      setSaving(null);
      void list.reload();
    }
  };

  return (
    <>
      {shown.length === 0 && !list.hasMore ? <p className="text-body-sm text-fg-muted">Nobody has been added yet.</p> : null}
      <ul aria-label="Members" className="divide-y divide-subtle">
        {shown.map((member) => {
          const isIn = isInProject(member);
          return (
            <li key={member.id} className="flex items-center gap-3 py-2">
              <Initial name={member.name} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-body-sm text-fg-primary">{member.name}</p>
                <p className="flex gap-x-3 text-caption text-fg-muted">
                  <span className="shrink-0">{roleLabel(member.role)}</span>
                  {member.email ? <span className="truncate">{member.email}</span> : null}
                </p>
              </div>
              {canManage ? (
                <Button
                  flat
                  size="sm"
                  variant={isIn ? "ghost" : "secondary"}
                  aria-label={`${isIn ? "Remove" : "Add"} ${member.name}`}
                  loading={saving === member.id}
                  disabledReason={disabledReason}
                  onClick={() => void toggle(member)}
                >
                  {isIn ? "Remove" : "Add"}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
    </>
  );
}
