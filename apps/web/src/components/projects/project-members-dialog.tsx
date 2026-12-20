"use client";

import * as React from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  getClipColor,
  getInitials,
  RenderBar,
  RoleBadge,
  toast,
} from "@repo/ui";
import {
  api,
  type ProjectMemberRow,
} from "@/lib/api-client";
import { LoadMore } from "@/components/ui/data-table";
import { useCursorList } from "@/lib/use-cursor-list";
import { errorCopy } from "@/lib/reason-copy";

export interface ProjectMembersDialogProps {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `manage_access` from the project's `_perm`. */
  canManage: boolean;
}

export function ProjectMembersDialog({ open, onOpenChange, ...rest }: ProjectMembersDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Project members &amp; access</DialogTitle>
          <DialogDescription>
            Assign editors and internal collaborators to this project, or toggle portal visibility for client reviewers.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so the list is asked for then. */}
        <ProjectMemberList {...rest} />
      </DialogContent>
    </Dialog>
  );
}

const membersOf = (page: { members: ProjectMemberRow[] }) => page.members;

function ProjectMemberList({ projectId, canManage }: Pick<ProjectMembersDialogProps, "projectId" | "canManage">) {
  const list = useCursorList({
    queryKey: ["project-members", projectId],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listProjectMembers(projectId, undefined, { cursor }, signal),
    itemsOf: membersOf,
  });
  const { items: members, loading, error, reload: loadMembers } = list;

  React.useEffect(() => {
    if (error) toast.error(errorCopy(error, "Could not load project members."));
  }, [error]);

  const handleToggleClientAccess = async (member: ProjectMemberRow) => {
    try {
      await api.updateProjectClientAccess(
        projectId,
        member.id,
        !member.hasProjectAccess,
      );
      toast.success(
        !member.hasProjectAccess
          ? `Granted ${member.name} portal access to this project.`
          : `Removed ${member.name} from this project.`,
      );
      await loadMembers();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not update project access."),
      );
    }
  };

  const handleToggleProjectAssignment = async (member: ProjectMemberRow) => {
    try {
      await api.updateProjectMemberAssignment(projectId, {
        memberId: member.id,
        assigned: !member.isAssignedToProject,
      });
      toast.success(
        !member.isAssignedToProject
          ? `Assigned ${member.name} to this project.`
          : `Unassigned ${member.name} from this project.`,
      );
      await loadMembers();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not update project assignment."),
      );
    }
  };

  return (
    <>
        {loading ? (
          <RenderBar label="Loading members" />
        ) : (
          <div className="max-h-96 divide-y divide-border overflow-y-auto rounded-md border border-border">
            {members.map((member) => {
              const clip = getClipColor(member.userId);
              const isClient = member.role === "client_reviewer";
              return (
                <div
                  key={member.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium text-accent-fg"
                      style={{ backgroundColor: clip.hex }}
                    >
                      {getInitials(member.name)}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {member.name}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {member.email}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <RoleBadge role={member.role} />
                    {isClient && canManage ? (
                      <Button
                        type="button"
                        size="sm"
                        variant={
                          member.hasProjectAccess ? "secondary" : "outline"
                        }
                        onClick={() => {
                          void handleToggleClientAccess(member);
                        }}
                      >
                        {member.hasProjectAccess ? "Assigned" : "Grant"}
                      </Button>
                    ) : !isClient && canManage ? (
                      <Button
                        type="button"
                        size="sm"
                        variant={
                          member.isAssignedToProject ? "secondary" : "outline"
                        }
                        onClick={() => {
                          void handleToggleProjectAssignment(member);
                        }}
                      >
                        {member.isAssignedToProject ? "Assigned" : "Assign"}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      {list.hasMore ? <LoadMore loading={list.loadingMore} onClick={list.loadMore} /> : null}
    </>
  );
}
