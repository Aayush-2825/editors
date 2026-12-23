"use client";

import * as React from "react";
import Link from "next/link";
import {
  ActivityIcon,
  AlertCircleIcon,
  BriefcaseIcon,
  BuildingIcon,
  CopyIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import {
  canClientInviteRoleHint,
  canClientUpdateRoleHint,
} from "@repo/auth-client";
import {
  defaultEmploymentTypeForRole,
  EMPLOYMENT_TYPES,
  TENANT_ROLES,
  type AuditLogEntry,
  type EmploymentType,
  type TenantRole,
} from "@repo/shared";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CountNumeral,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FilmLeader,
  Input,
  InviteTimeline,
  RenderBar,
  RoleGlyph,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Skeleton,
  StatusGlyph,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  formatAuditActionLabel,
  formatEmploymentLabel,
  formatRoleLabel,
  getClipColor,
  getInitials,
  toast,
} from "@repo/ui";
import { useQuery } from "@tanstack/react-query";
import { LoadMore } from "@/components/ui/data-table";
import { CLIENTS_CUT, fetchAllClients, useCursorList } from "@/lib/use-cursor-list";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { hasActiveSession } from "@/lib/auth-client";
import { invitationErrorMessage } from "@/lib/auth-errors";
import {
  api,
  ApiClientError,
  type WorkspaceClientRow,
  type WorkspaceCurrentResponse,
  type WorkspaceInvitationRow,
  type WorkspaceMemberRow,
} from "@/lib/api-client";
import { buildControlPlaneOrigin } from "@/lib/tenant";

import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy, READ_ONLY, CopyError } from "@/lib/reason-copy";
import { Button as FlatButton } from "@/components/ui/button";
import { useWorkspaceSession } from "@/components/providers";
function formatDayHeading(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isToday) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return "Yesterday";
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(d);
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.max(0, Math.floor(diffMs / 60000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

const membersOf = (page: { members: WorkspaceMemberRow[] }) => page.members;
const invitationsOf = (page: { invitations: WorkspaceInvitationRow[] }) => page.invitations;

export default function TeamManagementPage() {
  // Read again while the page is open, so a lock reaches the controls without a reload.
  const liveStatus = useWorkspaceSession()?.currentWorkspace?.workspace.status;
  const [current, setCurrent] = React.useState<WorkspaceCurrentResponse | null>(
    null,
  );
  const memberList = useCursorList({
    queryKey: ["team", "members"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listMembers(undefined, { cursor }, signal),
    itemsOf: membersOf,
  });
  const invitationList = useCursorList({
    queryKey: ["team", "invitations"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listInvitations(undefined, { cursor }, signal),
    itemsOf: invitationsOf,
  });
  // All of them: they name members' clients and fill the invite picker.
  const clientQuery = useQuery({ queryKey: ["team", "clients"], queryFn: fetchAllClients, staleTime: 0 });
  const members = memberList.items;
  const invitations = invitationList.items;
  const clients: WorkspaceClientRow[] = clientQuery.data?.items ?? [];
  /** What the server says may be done with the team (Invariant 11). */
  const teamActions: string[] = invitationList.first?._perm?.actions ?? [];
  const [auditLogs, setAuditLogs] = React.useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  // Invite dialog
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [inviteEmail, setInviteEmail] = React.useState("");
  const [inviteRole, setInviteRole] = React.useState<TenantRole>("editor");
  const [inviteEmployment, setInviteEmployment] =
    React.useState<EmploymentType>("in_house");
  const [inviteClientId, setInviteClientId] = React.useState<string>("");
  const [inviteProjectIds, setInviteProjectIds] = React.useState("");
  const [inviting, setInviting] = React.useState(false);

  // Create client dialog
  const [clientOpen, setClientOpen] = React.useState(false);
  const [clientName, setClientName] = React.useState("");
  const [clientCompany, setClientCompany] = React.useState("");
  const [clientEmail, setClientEmail] = React.useState("");
  const [creatingClient, setCreatingClient] = React.useState(false);

  // Edit client project access dialog
  const [accessTarget, setAccessTarget] =
    React.useState<WorkspaceMemberRow | null>(null);
  const [accessProjectInput, setAccessProjectInput] = React.useState("");
  const [savingAccess, setSavingAccess] = React.useState(false);

  // Remove member confirm & inspector selection
  const [removeTarget, setRemoveTarget] =
    React.useState<WorkspaceMemberRow | null>(null);
  const [selectedMemberId, setSelectedMemberId] = React.useState<string | null>(
    null,
  );
  const [isMobileViewport, setIsMobileViewport] = React.useState(false);

  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(max-width: 1023px)");
    const update = () => setIsMobileViewport(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const fetchWorkspaceData = React.useCallback(async () => {
    const signedIn = await hasActiveSession();
    if (!signedIn) {
      throw new CopyError("Sign in on your workspace subdomain to manage team access.");
    }
    const wsCurrent = await api.getCurrentWorkspace();
    const aRes = await api.listAuditLogs(50, 0);
    return { wsCurrent, aRes };
  }, []);

  const { reload: reloadMembers } = memberList;
  const { reload: reloadInvitations } = invitationList;
  const { refetch: reloadClients } = clientQuery;

  const loadWorkspaceData = React.useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [{ wsCurrent, aRes }] = await Promise.all([
        fetchWorkspaceData(),
        reloadMembers(),
        reloadInvitations(),
        reloadClients(),
      ]);
      setCurrent(wsCurrent);
      setAuditLogs(aRes.auditLogs);
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Owner or Project Manager access on a workspace subdomain is required."),
      );
    } finally {
      setLoading(false);
    }
  }, [fetchWorkspaceData, reloadMembers, reloadInvitations, reloadClients]);

  React.useEffect(() => {
    let active = true;
    fetchWorkspaceData()
      .then(({ wsCurrent, aRes }) => {
        if (!active) return;
        setCurrent(wsCurrent);
        setAuditLogs(aRes.auditLogs);
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(
          errorCopy(err, "Owner or Project Manager access on a workspace subdomain is required."),
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchWorkspaceData]);

  const listError = memberList.error ?? invitationList.error ?? clientQuery.error;
  const actor = current?.actor;
  const isReadOnly = (liveStatus ?? current?.workspace.status) === "read_only";
  const clientNameMap = new Map(clients.map((c) => [c.id, c.name]));

  const allowedInviteRoles = TENANT_ROLES.filter((roleOption) =>
    canClientInviteRoleHint(
      actor?.role ?? null,
      roleOption,
    ),
  );

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inviteRole === "client_reviewer" && !inviteClientId) {
      toast.error("Select or create a client before inviting a client_reviewer.");
      return;
    }

    setInviting(true);
    try {
      const projectIds = inviteProjectIds
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);

      const res = await api.createInvitation({
        email: inviteEmail.trim().toLowerCase(),
        role: inviteRole,
        employmentType: inviteEmployment,
        ...(inviteRole === "client_reviewer"
          ? { clientId: inviteClientId, projectIds }
          : {}),
      });

      const controlOrigin = buildControlPlaneOrigin(window.location.origin);
      const url = `${controlOrigin}/accept-invite?id=${encodeURIComponent(res.invitation.id)}`;
      await navigator.clipboard?.writeText(url).catch(() => undefined);

      toast.success(
        `Invitation sent to ${res.invitation.email} (link copied to clipboard).`,
      );
      setInviteOpen(false);
      setInviteEmail("");
      setInviteClientId("");
      setInviteProjectIds("");
      await loadWorkspaceData();
    } catch (err) {
      toast.error(
        invitationErrorMessage(
          err instanceof ApiClientError ? err : null,
          errorCopy(err, "Failed to send invitation."),
        ),
      );
    } finally {
      setInviting(false);
    }
  };

  const handleCreateClient = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingClient(true);
    try {
      const res = await api.createClient({
        name: clientName.trim(),
        company: clientCompany.trim() || undefined,
        contactEmail: clientEmail.trim() || undefined,
      });
      toast.success(`Client "${res.client.name}" created.`);
      setInviteClientId(res.client.id);
      setClientOpen(false);
      setClientName("");
      setClientCompany("");
      setClientEmail("");
      await loadWorkspaceData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not create client."),
      );
    } finally {
      setCreatingClient(false);
    }
  };

  const handleRoleChange = async (
    member: WorkspaceMemberRow,
    nextRole: TenantRole,
  ) => {
    if (nextRole === "client_reviewer" && !member.clientId && clients[0]) {
      // Require clientId when switching to client_reviewer
      toast.info("Assign a client organization to complete client_reviewer binding.");
    }
    try {
      await api.updateMemberRole(member.id, {
        role: nextRole,
        employmentType: defaultEmploymentTypeForRole(nextRole),
        ...(nextRole === "client_reviewer"
          ? {
              clientId: member.clientId ?? clients[0]?.id ?? null,
              projectIds: member.projectIds,
            }
          : { clientId: null }),
      });
      toast.success(`Updated role for ${member.name}.`);
      await loadWorkspaceData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not update member role."),
      );
    }
  };

  const handleRevokeInvitation = async (invitationId: string) => {
    try {
      await api.revokeInvitation(invitationId);
      toast.success("Invitation revoked.");
      await loadWorkspaceData();
    } catch (err) {
      toast.error(
        invitationErrorMessage(
          err instanceof ApiClientError ? err : null,
          errorCopy(err, "Could not revoke invitation."),
        ),
      );
    }
  };

  const handleSaveClientAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessTarget) return;
    setSavingAccess(true);
    try {
      const projectIds = accessProjectInput
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      await api.updateClientAccess(accessTarget.id, projectIds);
      toast.success("Updated client reviewer project allowlist.");
      setAccessTarget(null);
      await loadWorkspaceData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not update project allowlist."),
      );
    } finally {
      setSavingAccess(false);
    }
  };

  const handleRemoveMember = async () => {
    if (!removeTarget) return;
    try {
      await api.removeMember(removeTarget.id);
      toast.success(`Removed ${removeTarget.name} from workspace.`);
      setRemoveTarget(null);
      await loadWorkspaceData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not remove member."),
      );
    }
  };

  const copyInviteLink = (invitationId: string) => {
    const controlOrigin = buildControlPlaneOrigin(window.location.origin);
    const url = `${controlOrigin}/accept-invite?id=${encodeURIComponent(invitationId)}`;
    void navigator.clipboard.writeText(url);
    toast.success("Invitation URL copied.");
  };

  const selectedMember =
    members.find((m) => m.id === selectedMemberId) ?? null;

  const renderInspectorBody = (member: WorkspaceMemberRow) => {
    const clip = getClipColor(member.id);
    const editableRoles = TENANT_ROLES.filter((r) =>
      canClientUpdateRoleHint(
        actor?.role ?? null,
        member.role,
        r,
      ),
    );
    const canRemove =
      canClientUpdateRoleHint(
        actor?.role ?? null,
        member.role,
        member.role,
      ) &&
      member.userId !== actor?.userId &&
      !isReadOnly;

    return (
      <div className="flex flex-col gap-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div
              style={{
                backgroundColor: clip.softBg,
                color: clip.textHex,
                border: `1px solid ${clip.borderHex}`,
              }}
              className="flex size-10 shrink-0 items-center justify-center rounded-md text-label font-medium"
            >
              {getInitials(member.name)}
            </div>
            <div className="min-w-0">
              <p className="truncate text-label text-foreground">
                {member.name}
              </p>
              <p className="truncate font-mono text-caption text-muted-foreground">
                {member.email}
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Close inspector"
            onClick={() => setSelectedMemberId(null)}
            className="hidden lg:inline-flex"
          >
            <XIcon strokeWidth={ICON_STROKE} className="size-4" />
          </Button>
        </div>

        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <span className="text-caption text-muted-foreground">Role</span>
          {editableRoles.length > 1 && !isReadOnly ? (
            <Select
              value={member.role}
              onValueChange={(v) =>
                void handleRoleChange(member, v as TenantRole)
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {editableRoles.map((r) => (
                    <SelectItem key={r} value={r}>
                      {formatRoleLabel(r)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          ) : (
            <div className="flex items-center gap-2 text-body text-foreground">
              <RoleGlyph role={member.role} />
              <span>{formatRoleLabel(member.role)}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border pt-4">
          <span className="text-caption text-muted-foreground">Two-factor</span>
          <StatusGlyph
            kind={member.twoFactorEnabled ? "two_factor_on" : "two_factor_off"}
          />
        </div>

        <div className="flex items-center justify-between border-t border-border pt-4">
          <span className="text-caption text-muted-foreground">Type</span>
          <span className="text-caption text-foreground">
            {formatEmploymentLabel(member.employmentType)}
          </span>
        </div>

        {member.role === "client_reviewer" ? (
          <div className="flex flex-col gap-2.5 border-t border-border pt-4">
            <div className="flex items-center justify-between">
              <span className="text-caption text-muted-foreground">
                Client scope
              </span>
              <FlatButton
                flat
                variant="secondary"
                size="sm"
                disabledReason={isReadOnly ? READ_ONLY : undefined}
                onClick={() => {
                  setAccessTarget(member);
                  setAccessProjectInput(member.projectIds.join(", "));
                }}
              >
                Edit scope
              </FlatButton>
            </div>
            <p className="font-mono text-caption text-muted-foreground">
              {member.projectIds.length > 0
                ? member.projectIds.join(", ")
                : "All client projects"}
            </p>
          </div>
        ) : null}

        {canRemove ? (
          <div className="border-t border-border pt-4">
            <Button
              variant="destructive"
              className="w-full"
              onClick={() => setRemoveTarget(member)}
            >
              <Trash2Icon data-icon="inline-start" />
              Remove member
            </Button>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={current?.workspace.name ?? "Studio"}
      workspaceStatus={current?.workspace.status}
      breadcrumbs={[]}
      pageTitle="Team"
      inspector={selectedMember ? renderInspectorBody(selectedMember) : undefined}
      user={
        actor
          ? {
              name: actor.name,
              email: actor.email,
              role: actor.role ?? undefined,
            }
          : null
      }
      banner={
        isReadOnly ? (
          <Alert variant="warning">
            <AlertCircleIcon />
            <AlertTitle>Workspace in read-only mode</AlertTitle>
            <AlertDescription>
              Inviting, role changes, and member removals are paused while billing is in grace period.
            </AlertDescription>
          </Alert>
        ) : null
      }
      headerActions={
        <Button
          variant="outline"
          size="sm"
          aria-label="Refresh"
          className="px-2.5 sm:px-3"
          onClick={() => void loadWorkspaceData()}
        >
          <RefreshCwIcon data-icon="inline-start" />
          <span className="hidden sm:inline">Refresh</span>
        </Button>
      }
    >
      {loading || memberList.loading || invitationList.loading || clientQuery.isPending ? (
        <div className="flex flex-col gap-5">
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      ) : errorMsg || listError || !current ? (
        <Card className="max-w-lg">
          <CardHeader>
            <CardTitle>Team management unavailable</CardTitle>
            <CardDescription>
              {errorMsg ??
                errorCopy(listError, "Owner or Project Manager access on a workspace subdomain is required.")}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-3">
            <Button variant="outline" asChild>
              <Link href="/">Studio home</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {clientQuery.data?.truncated ? <p className="text-xs text-muted-foreground">{CLIENTS_CUT}</p> : null}
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="flex flex-col gap-1.5">
              <h1 className="text-display tracking-heading text-foreground">
                Team &amp; Access
              </h1>
              <p className="flex items-center gap-2 text-caption text-muted-foreground">
                <span>
                  <CountNumeral value={members.length} className="text-foreground" />
                  {memberList.hasMore ? "+" : ""}{" "}
                  {members.length === 1 ? "member" : "members"}
                </span>
                <span aria-hidden="true" className="text-border">
                  ·
                </span>
                <span>
                  <CountNumeral value={invitations.length} className="text-foreground" />
                  {invitationList.hasMore ? "+" : ""}{" "}
                  {invitations.length === 1 ? "invitation" : "invitations"}
                </span>
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <Dialog open={clientOpen} onOpenChange={setClientOpen}>
                <DialogTrigger asChild>
                  <FlatButton
                flat variant="secondary" disabledReason={isReadOnly ? READ_ONLY : undefined}>
                    <BuildingIcon data-icon="inline-start" />
                    New client
                  </FlatButton>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Create client organization</DialogTitle>
                    <DialogDescription>
                      Create a client organization before inviting client reviewers to the review portal.
                    </DialogDescription>
                  </DialogHeader>
                  <form
                    onSubmit={handleCreateClient}
                    className="flex flex-col gap-4"
                  >
                    <FieldGroup>
                      <Field>
                        <FieldLabel htmlFor="client-name">Client name</FieldLabel>
                        <Input
                          id="client-name"
                          required
                          placeholder="Northstar Athletics"
                          value={clientName}
                          onChange={(e) => setClientName(e.target.value)}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="client-company">
                          Company (optional)
                        </FieldLabel>
                        <Input
                          id="client-company"
                          placeholder="Northstar Corp"
                          value={clientCompany}
                          onChange={(e) => setClientCompany(e.target.value)}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="client-email">
                          Primary contact email (optional)
                        </FieldLabel>
                        <Input
                          id="client-email"
                          type="email"
                          placeholder="brand@northstar.com"
                          value={clientEmail}
                          onChange={(e) => setClientEmail(e.target.value)}
                        />
                      </Field>
                    </FieldGroup>
                    <DialogFooter>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setClientOpen(false)}
                      >
                        Cancel
                      </Button>
                      <Button type="submit" disabled={creatingClient}>
                        {creatingClient ? (
                          <RenderBar indeterminate label="Creating client" />
                        ) : (
                          <>
                            <PlusIcon data-icon="inline-start" />
                            Create client
                          </>
                        )}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>

              <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
                <DialogTrigger asChild>
                  <FlatButton
                flat disabledReason={isReadOnly ? READ_ONLY : undefined} variant="primary">
                    <UserPlusIcon data-icon="inline-start" />
                    Invite member
                  </FlatButton>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Invite workspace member</DialogTitle>
                    <DialogDescription>
                      Invitations expire in 7 days.
                    </DialogDescription>
                  </DialogHeader>

                  <form
                    onSubmit={handleInviteSubmit}
                    className="flex flex-col gap-4"
                  >
                    <FieldGroup>
                      <Field>
                        <FieldLabel htmlFor="invite-email">Email</FieldLabel>
                        <Input
                          id="invite-email"
                          type="email"
                          required
                          placeholder="colleague@studio.com"
                          value={inviteEmail}
                          onChange={(e) => setInviteEmail(e.target.value)}
                        />
                      </Field>

                      <div className="grid gap-4 sm:grid-cols-2">
                        <Field>
                          <FieldLabel htmlFor="invite-role">Role</FieldLabel>
                          <Select
                            value={inviteRole}
                            onValueChange={(v) => {
                              const next = v as TenantRole;
                              setInviteRole(next);
                              setInviteEmployment(
                                defaultEmploymentTypeForRole(next),
                              );
                            }}
                          >
                            <SelectTrigger id="invite-role">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                {allowedInviteRoles.map((r) => (
                                  <SelectItem key={r} value={r}>
                                    {r}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        </Field>

                        <Field>
                          <FieldLabel htmlFor="invite-employment">
                            Employment type
                          </FieldLabel>
                          <Select
                            value={inviteEmployment}
                            onValueChange={(v) =>
                              setInviteEmployment(v as EmploymentType)
                            }
                          >
                            <SelectTrigger id="invite-employment">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                {EMPLOYMENT_TYPES.map((et) => (
                                  <SelectItem key={et} value={et}>
                                    {et}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        </Field>
                      </div>

                      {inviteRole === "client_reviewer" ? (
                        <>
                          <Field>
                            <FieldLabel htmlFor="invite-client">
                              Client organization (required)
                            </FieldLabel>
                            <Select
                              value={inviteClientId}
                              onValueChange={setInviteClientId}
                            >
                              <SelectTrigger id="invite-client">
                                <SelectValue placeholder="Select a client" />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectGroup>
                                  {clients.map((c) => (
                                    <SelectItem key={c.id} value={c.id}>
                                      {c.name}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                            <FieldDescription>
                              {clients.length === 0
                                ? "Create a client first using the New client button."
                                : "Client reviewers are strictly isolated to this client's portal."}
                            </FieldDescription>
                          </Field>

                          <Field>
                            <FieldLabel htmlFor="invite-projects">
                              Allowed project IDs (optional allowlist)
                            </FieldLabel>
                            <Input
                              id="invite-projects"
                              placeholder="proj_launch, proj_q4_social"
                              value={inviteProjectIds}
                              onChange={(e) =>
                                setInviteProjectIds(e.target.value)
                              }
                              className="font-mono text-xs"
                            />
                            <FieldDescription>
                              Comma-separated project IDs. Leave blank for all projects under this client.
                            </FieldDescription>
                          </Field>
                        </>
                      ) : null}
                    </FieldGroup>

                    <DialogFooter>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setInviteOpen(false)}
                      >
                        Cancel
                      </Button>
                      <Button type="submit" disabled={inviting}>
                        {inviting ? (
                          <RenderBar indeterminate label="Sending invitation" />
                        ) : (
                          <>
                            <UserPlusIcon data-icon="inline-start" />
                            Send invitation
                          </>
                        )}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            </div>
          </div>

          <Tabs defaultValue="members">
            <TabsList variant="playhead" className="gap-5 sm:gap-7">
              <TabsTrigger value="members" variant="playhead">
                <span>Members</span>
                <CountNumeral value={members.length} className="text-caption text-muted-foreground" />
                {memberList.hasMore ? "+" : null}
              </TabsTrigger>
              <TabsTrigger value="invitations" variant="playhead">
                <span>Invitations</span>
                <CountNumeral value={invitations.length} className="text-caption text-muted-foreground" />
                {invitationList.hasMore ? "+" : null}
              </TabsTrigger>
              <TabsTrigger value="audit" variant="playhead">
                <span>Audit log</span>
                <CountNumeral value={auditLogs.length} className="text-caption text-muted-foreground" />
              </TabsTrigger>
            </TabsList>

            {/* MEMBERS CALL SHEET */}
            <TabsContent value="members" className="pt-4">
              {members.length === 0 ? (
                <Empty className="rounded-lg border border-border bg-card">
                  <EmptyHeader>
                    <FilmLeader size={160} />
                    <EmptyTitle>No members yet</EmptyTitle>
                  </EmptyHeader>
                  <EmptyContent>
                    <FlatButton
                flat
                      variant="primary"
                      disabledReason={isReadOnly ? READ_ONLY : undefined}
                      onClick={() => setInviteOpen(true)}
                    >
                      <UserPlusIcon data-icon="inline-start" />
                      Invite member
                    </FlatButton>
                  </EmptyContent>
                </Empty>
              ) : (
                <div className="overflow-hidden rounded-lg border border-border bg-card">
                  {/* Fixed-column caption header row (desktop) */}
                  <div className="hidden md:grid md:grid-cols-team-head md:items-center md:border-b md:border-border md:bg-card md:py-2.5 md:text-caption md:text-tertiary-foreground">
                    <span />
                    <span />
                    <span className="px-2">Member</span>
                    <span>Role</span>
                    <span className="text-center">2FA</span>
                    <span>Type</span>
                    <span>Scope</span>
                    <span />
                  </div>

                  <div className="divide-y divide-border">
                    {members.map((member) => {
                      const clip = getClipColor(member.id);
                      const clientClip = member.clientId
                        ? getClipColor(member.clientId)
                        : clip;
                      const isSelected = selectedMemberId === member.id;

                      return (
                        <div
                          key={member.id}
                          role="button"
                          tabIndex={0}
                          aria-label={`Inspect ${member.name}`}
                          onClick={() =>
                            setSelectedMemberId((prev) =>
                              prev === member.id ? null : member.id,
                            )
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setSelectedMemberId((prev) =>
                                prev === member.id ? null : member.id,
                              );
                            }
                          }}
                          className={`group relative grid h-16 cursor-pointer grid-cols-team-row items-center transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring md:grid-cols-team-head ${
                            isSelected
                              ? "bg-secondary/70"
                              : "hover:bg-secondary/50"
                          }`}
                        >
                          {/* 3px clip colour marker */}
                          <span
                            aria-hidden="true"
                            style={{ backgroundColor: clip.hex }}
                            className="h-full w-0.75"
                          />

                          {/* 40px Avatar */}
                          <div className="flex items-center justify-center">
                            <span
                              style={{
                                backgroundColor: clip.softBg,
                                color: clip.textHex,
                                border: `1px solid ${clip.borderHex}`,
                              }}
                              className="flex size-10 items-center justify-center rounded-md text-label font-medium"
                            >
                              {getInitials(member.name)}
                            </span>
                          </div>

                          {/* Name + mono email */}
                          <div className="min-w-0 px-2">
                            <p className="truncate text-label text-foreground">
                              {member.name}
                            </p>
                            <p className="truncate font-mono text-caption text-muted-foreground">
                              {member.email}
                            </p>
                          </div>

                          {/* Mobile compact glyphs (Role + 2FA) */}
                          <div className="flex items-center gap-2.5 pr-2 md:hidden">
                            <RoleGlyph
                              role={member.role}
                              className="text-muted-foreground"
                            />
                            <StatusGlyph
                              kind={
                                member.twoFactorEnabled
                                  ? "two_factor_on"
                                  : "two_factor_off"
                              }
                            />
                          </div>

                          {/* Desktop: Role (160) */}
                          <div className="hidden min-w-0 items-center gap-2 pr-2 md:flex">
                            <RoleGlyph
                              role={member.role}
                              className="text-muted-foreground"
                            />
                            <span className="truncate text-caption text-foreground">
                              {formatRoleLabel(member.role)}
                            </span>
                          </div>

                          {/* Desktop: 2FA (48) */}
                          <div className="hidden items-center justify-center md:flex">
                            <StatusGlyph
                              kind={
                                member.twoFactorEnabled
                                  ? "two_factor_on"
                                  : "two_factor_off"
                              }
                            />
                          </div>

                          {/* Desktop: Type (120) */}
                          <div className="hidden min-w-0 items-center gap-1.5 pr-2 md:flex">
                            <BriefcaseIcon strokeWidth={ICON_STROKE} className="size-4 shrink-0 text-tertiary-foreground" />
                            <span className="truncate text-caption text-muted-foreground">
                              {formatEmploymentLabel(member.employmentType)}
                            </span>
                          </div>

                          {/* Desktop: Scope (160) */}
                          <div className="hidden min-w-0 items-center pr-2 md:flex">
                            {member.role === "client_reviewer" ? (
                              <span
                                style={{
                                  backgroundColor: clientClip.softBg,
                                  color: clientClip.textHex,
                                  border: `1px solid ${clientClip.borderHex}`,
                                }}
                                className="inline-flex max-w-full truncate rounded-md px-2 py-0.5 text-caption"
                              >
                                {member.clientId
                                  ? clientNameMap.get(member.clientId) ??
                                    "Client"
                                  : "Unbound"}
                              </span>
                            ) : (
                              <span className="text-caption text-tertiary-foreground">
                                —
                              </span>
                            )}
                          </div>

                          {/* Menu (40): visible on hover/focus or mobile */}
                          <div className="flex items-center justify-center">
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Manage ${member.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedMemberId((prev) =>
                                  prev === member.id ? null : member.id,
                                );
                              }}
                              className="transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                            >
                              <MoreHorizontalIcon strokeWidth={ICON_STROKE} className="size-4" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {memberList.hasMore ? <LoadMore loading={memberList.loadingMore} onClick={memberList.loadMore} /> : null}
            </TabsContent>

            {/* INVITATIONS */}
            <TabsContent value="invitations" className="pt-4">
              {invitations.length === 0 ? (
                <Empty className="rounded-lg border border-border bg-card">
                  <EmptyHeader>
                    <FilmLeader size={160} />
                    <EmptyTitle>No invitations yet</EmptyTitle>
                  </EmptyHeader>
                  <EmptyContent>
                    <FlatButton
                flat
                      variant="primary"
                      disabledReason={isReadOnly ? READ_ONLY : undefined}
                      onClick={() => setInviteOpen(true)}
                    >
                      <UserPlusIcon data-icon="inline-start" />
                      Invite member
                    </FlatButton>
                  </EmptyContent>
                </Empty>
              ) : (
                <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                  {invitations.map((inv) => {
                    const clip = getClipColor(inv.id);
                    const stage =
                      inv.status === "accepted"
                        ? "joined"
                        : inv.status === "canceled" || inv.status === "rejected"
                          ? "revoked"
                          : "sent";
                    return (
                      <div
                        key={inv.id}
                        style={{
                          borderLeftWidth: "3px",
                          borderLeftColor: clip.hex,
                        }}
                        className="group flex min-h-16 flex-col justify-between gap-3 px-4 py-3 transition-colors hover:bg-secondary/50 sm:flex-row sm:items-center"
                      >
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-4">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <RoleGlyph
                              role={inv.role}
                              className="text-muted-foreground"
                            />
                            <span className="truncate font-mono text-label text-foreground">
                              {inv.email}
                            </span>
                          </div>
                          <InviteTimeline stage={stage} clipId={inv.id} />
                          <span className="studio-tabular text-caption text-tertiary-foreground">
                            Exp {new Date(inv.expiresAt).toLocaleDateString()}
                          </span>
                        </div>

                        {inv.status === "pending" ? (
                          <div className="flex shrink-0 items-center gap-2 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => copyInviteLink(inv.id)}
                            >
                              <CopyIcon data-icon="inline-start" />
                              Copy link
                            </Button>
                            {/* Owner and PM invitations are cancelled by whoever may send them. */}
                            {teamActions.includes("manage_team") &&
                            (teamActions.includes("grant_privileged_role") ||
                              (inv.role !== "agency_owner" && inv.role !== "project_manager")) ? (
                              <Button
                                variant="destructive"
                                size="sm"
                                onClick={() => void handleRevokeInvitation(inv.id)}
                              >
                                Revoke
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
              {invitationList.hasMore ? <LoadMore loading={invitationList.loadingMore} onClick={invitationList.loadMore} /> : null}
            </TabsContent>

            {/* AUDIT LOG */}
            <TabsContent value="audit" className="pt-4">
              {auditLogs.length === 0 ? (
                <Empty className="rounded-lg border border-border bg-card">
                  <EmptyHeader>
                    <FilmLeader size={160} />
                    <EmptyTitle>No activity yet</EmptyTitle>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div className="flex flex-col gap-6">
                  {Array.from(
                    auditLogs.reduce((map, entry) => {
                      const day = formatDayHeading(entry.createdAt);
                      const list = map.get(day) ?? [];
                      list.push(entry);
                      map.set(day, list);
                      return map;
                    }, new Map<string, AuditLogEntry[]>()),
                  ).map(([dayHeading, entries]) => (
                    <section key={dayHeading} className="flex flex-col gap-2">
                      <h3 className="sticky top-12 z-10 bg-background py-1.5 text-caption font-medium text-muted-foreground">
                        {dayHeading}
                      </h3>
                      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                        {entries.map((entry) => {
                          const clip = getClipColor(entry.action);
                          const isInvite = entry.action.includes("invit");
                          return (
                            <div
                              key={entry.id}
                              className="flex h-12 items-center justify-between gap-3 px-4"
                            >
                              <div className="flex min-w-0 items-center gap-3">
                                <span
                                  aria-hidden="true"
                                  style={{
                                    backgroundColor: clip.softBg,
                                    color: clip.textHex,
                                  }}
                                  className="flex size-7 shrink-0 items-center justify-center rounded-md"
                                >
                                  {isInvite ? (
                                    <UserPlusIcon strokeWidth={ICON_STROKE} className="size-4" />
                                  ) : (
                                    <ActivityIcon strokeWidth={ICON_STROKE} className="size-4" />
                                  )}
                                </span>
                                <span className="truncate text-body text-foreground">
                                  {formatAuditActionLabel(entry.action)}
                                </span>
                              </div>
                              <span className="studio-tabular shrink-0 text-caption text-tertiary-foreground">
                                {formatRelativeTime(entry.createdAt)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </div>
      )}

      {/* Client Project Access Dialog */}
      <Dialog
        open={Boolean(accessTarget)}
        onOpenChange={(open) => {
          if (!open) setAccessTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Client Reviewer Project Allowlist</DialogTitle>
            <DialogDescription>
              Restrict <span className="text-foreground">{accessTarget?.email}</span> to specific project IDs, or leave empty for all projects owned by their bound client.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveClientAccess} className="flex flex-col gap-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="allowlist-projects">
                  Project IDs (comma-separated)
                </FieldLabel>
                <Input
                  id="allowlist-projects"
                  value={accessProjectInput}
                  onChange={(e) => setAccessProjectInput(e.target.value)}
                  placeholder="proj_1, proj_2"
                  className="font-mono text-xs"
                />
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setAccessTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={savingAccess}>
                {savingAccess ? <RenderBar indeterminate label="Saving" /> : "Save allowlist"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Mobile Bottom Sheet Inspector (only opens below lg so desktop uses inline right inspector) */}
      <Sheet
        open={Boolean(selectedMember) && isMobileViewport}
        onOpenChange={(open) => {
          if (!open) setSelectedMemberId(null);
        }}
      >
        <SheetContent side="bottom" className="lg:hidden">
          <SheetHeader className="sr-only">
            <SheetTitle>{selectedMember?.name ?? "Member"}</SheetTitle>
            <SheetDescription>Member details and role actions</SheetDescription>
          </SheetHeader>
          <div className="p-4">
            {selectedMember ? renderInspectorBody(selectedMember) : null}
          </div>
        </SheetContent>
      </Sheet>

      {/* Remove Member Confirm */}
      <AlertDialog
        open={Boolean(removeTarget)}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removeTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              They will lose access to {current?.workspace.name} immediately. An immutable audit log entry will be recorded.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleRemoveMember()}>
              Remove member
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppStudioFrame>
  );
}
