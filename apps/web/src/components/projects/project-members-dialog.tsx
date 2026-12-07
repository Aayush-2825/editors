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
  ApiClientError,
  type ProjectMemberRow,
} from "@/lib/api-client";

export interface ProjectMembersDialogProps {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canManage: boolean;
  readOnly: boolean;
}

export function ProjectMembersDialog({
  projectId,
  open,
  onOpenChange,
  canManage,
  readOnly,
}: ProjectMembersDialogProps) {
  const [members, setMembers] = React.useState<ProjectMemberRow[]>([]);
  const [loading, setLoading] = React.useState(false);

  const loadMembers = React.useCallback(async () => {
    try {
      const res = await api.listProjectMembers(projectId);
      setMembers(res.members);
    } catch (err) {
      toast.error(
        err instanceof ApiClientError
          ? err.message
          : "Could not load project members.",
      );
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  React.useEffect(() => {
    if (!open) return;
    let active = true;
    api
      .listProjectMembers(projectId)
      .then((res) => {
        if (active) setMembers(res.members);
      })
      .catch((err) => {
        if (active) {
          toast.error(
            err instanceof ApiClientError
              ? err.message
              : "Could not load project members.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, projectId]);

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
        err instanceof ApiClientError
          ? err.message
          : "Could not update project access.",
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
        err instanceof ApiClientError
          ? err.message
          : "Could not update project assignment.",
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Project members &amp; access</DialogTitle>
          <DialogDescription>
            Assign editors and internal collaborators to this project, or toggle portal visibility for client reviewers.
          </DialogDescription>
        </DialogHeader>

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
                      className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium text-black"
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
                        {member.assignedFolders.length > 0
                          ? ` · Folders: ${member.assignedFolders.join(", ")}`
                          : ""}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <RoleBadge role={member.role} />
                    {isClient && canManage && !readOnly ? (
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
                    ) : !isClient && canManage && !readOnly ? (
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
      </DialogContent>
    </Dialog>
  );
}
