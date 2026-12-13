"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircleIcon,
  Building2Icon,
  CopyIcon,
  CreditCardIcon,
  ExternalLinkIcon,
  MailOpenIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import {
  isValidWorkspaceSlug,
  SETUP_FEE_STATUSES,
  WORKSPACE_STATUSES,
  type SetupFeeStatus,
  type WorkspaceStatus,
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
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
  StatusBadge,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  api,
  ApiClientError,
  type AccessRequestRow,
  type MeResponse,
  type PlatformWorkspaceRow,
} from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";
import { buildWorkspaceOrigin } from "@/lib/tenant";

export default function PlatformAdminPage() {
  const [me, setMe] = React.useState<MeResponse | null>(null);
  const [workspaces, setWorkspaces] = React.useState<PlatformWorkspaceRow[]>(
    [],
  );
  const [billingRows, setBillingRows] = React.useState<
    Awaited<ReturnType<typeof api.getPlatformBilling>>["workspaces"]
  >([]);
  const [accessRequests, setAccessRequests] = React.useState<
    AccessRequestRow[]
  >([]);
  const [updatingAccessRequestId, setUpdatingAccessRequestId] =
    React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  // Create workspace dialog
  const [createOpen, setCreateOpen] = React.useState(false);
  const [name, setName] = React.useState("");
  const [slug, setSlug] = React.useState("");
  const [ownerName, setOwnerName] = React.useState("");
  const [ownerEmail, setOwnerEmail] = React.useState("");
  const [setupFeeStatus, setSetupFeeStatus] =
    React.useState<SetupFeeStatus>("pending");
  const [payoutsEnabled, setPayoutsEnabled] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [lastCreatedInviteUrl, setLastCreatedInviteUrl] = React.useState<
    string | null
  >(null);

  // Suspend confirmation dialog
  const [suspendTarget, setSuspendTarget] =
    React.useState<PlatformWorkspaceRow | null>(null);
  const [updatingId, setUpdatingId] = React.useState<string | null>(null);

  const fetchAll = React.useCallback(async () => {
    const signedIn = await hasActiveSession();
    if (!signedIn) {
      throw new ApiClientError(
        401,
        "UNAUTHORIZED",
        "Sign in with a Platform Admin account to manage agency workspaces.",
      );
    }
    const [meData, wsData, arData, billingData] = await Promise.all([
      api.getMe(),
      api.listPlatformWorkspaces(),
      api.listAccessRequests().catch(() => ({ accessRequests: [] })),
      api.getPlatformBilling().catch(() => ({ workspaces: [] })),
    ]);
    return { meData, wsData, arData, billingData };
  }, []);

  const loadAll = React.useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const { meData, wsData, arData, billingData } = await fetchAll();
      setMe(meData);
      setWorkspaces(wsData.workspaces);
      setAccessRequests(arData.accessRequests);
      setBillingRows(billingData.workspaces);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : "Platform administrator access required.",
      );
    } finally {
      setLoading(false);
    }
  }, [fetchAll]);

  React.useEffect(() => {
    let active = true;
    fetchAll()
      .then(({ meData, wsData, arData }) => {
        if (!active) return;
        setMe(meData);
        setWorkspaces(wsData.workspaces);
        setAccessRequests(arData.accessRequests);
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(
          err instanceof ApiClientError || err instanceof Error
            ? err.message
            : "Platform administrator access required.",
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchAll]);

  const handleNameChange = (value: string) => {
    setName(value);
    if (!slug || slug === slugify(name)) {
      setSlug(slugify(value));
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSlug = slug.trim().toLowerCase();
    if (!isValidWorkspaceSlug(cleanSlug)) {
      toast.error(
        "Slug must be 3-63 lowercase alphanumeric characters or single hyphens (not reserved).",
      );
      return;
    }

    setCreating(true);
    try {
      const created = await api.createPlatformWorkspace({
        name: name.trim(),
        slug: cleanSlug,
        ownerName: ownerName.trim(),
        ownerEmail: ownerEmail.trim().toLowerCase(),
        setupFeeStatus,
        payoutsEnabled,
      });

      const inviteUrl = `${window.location.origin}/accept-invite?id=${encodeURIComponent(created.ownerInvitation.id)}`;
      setLastCreatedInviteUrl(inviteUrl);
      toast.success(`Workspace "${created.workspace.name}" provisioned.`);
      setCreateOpen(false);
      setName("");
      setSlug("");
      setOwnerName("");
      setOwnerEmail("");
      setSetupFeeStatus("pending");
      setPayoutsEnabled(false);
      await loadAll();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not create workspace.",
      );
    } finally {
      setCreating(false);
    }
  };

  const handleStatusChange = async (
    workspace: PlatformWorkspaceRow,
    nextStatus: WorkspaceStatus,
  ) => {
    if (nextStatus === "suspended" && workspace.status !== "suspended") {
      setSuspendTarget(workspace);
      return;
    }

    // A direct lock from active is admin_lock (§4.4): a reason is required and audited.
    let reason: string | undefined;
    if (nextStatus === "read_only" && workspace.status === "active") {
      reason = window.prompt("Reason for locking this workspace (required):")?.trim();
      if (!reason) return;
    }

    setUpdatingId(workspace.id);
    try {
      await api.updateWorkspaceStatus(workspace.id, nextStatus, workspace.rowVersion, reason);
      toast.success(`${workspace.name} is now ${nextStatus}.`);
      await loadAll();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not update status.",
      );
    } finally {
      setUpdatingId(null);
    }
  };

  const confirmSuspend = async () => {
    if (!suspendTarget) return;
    setUpdatingId(suspendTarget.id);
    try {
      await api.updateWorkspaceStatus(
        suspendTarget.id,
        "suspended",
        suspendTarget.rowVersion,
        "Suspended via Platform Admin console",
      );
      toast.success(`${suspendTarget.name} suspended.`);
      setSuspendTarget(null);
      await loadAll();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not suspend workspace.",
      );
    } finally {
      setUpdatingId(null);
    }
  };

  const handleUpdateAccessRequest = async (
    request: AccessRequestRow,
    status: AccessRequestRow["status"],
  ) => {
    setUpdatingAccessRequestId(request.id);
    try {
      await api.updateAccessRequest(request.id, { status });
      toast.success(
        status === "approved"
          ? `Approved ${request.agencyName}. Provision the workspace when ready.`
          : `Marked ${request.agencyName} as ${status}.`,
      );
      await loadAll();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not update access request.",
      );
    } finally {
      setUpdatingAccessRequestId(null);
    }
  };

  const handleToggleSetupFee = async (
    workspace: PlatformWorkspaceRow,
    nextSetupFeeStatus: SetupFeeStatus,
  ) => {    setUpdatingId(workspace.id);
    try {
      await api.updateWorkspaceSettings(workspace.id, {
        setupFeeStatus: nextSetupFeeStatus,
      });
      toast.success(`Updated setup fee status for ${workspace.name}.`);
      await loadAll();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not update settings.",
      );
    } finally {
      setUpdatingId(null);
    }
  };

  const handleTogglePayouts = async (
    workspace: PlatformWorkspaceRow,
    nextEnabled: boolean,
  ) => {
    setUpdatingId(workspace.id);
    try {
      await api.updateWorkspaceSettings(workspace.id, {
        payoutsEnabled: nextEnabled,
      });
      toast.success(
        `Editor payouts ${nextEnabled ? "enabled" : "disabled"} for ${workspace.name}.`,
      );
      await loadAll();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not toggle payouts.",
      );
    } finally {
      setUpdatingId(null);
    }
  };

  const activeCount = workspaces.filter((w) => w.status === "active").length;
  const readOnlyCount = workspaces.filter(
    (w) => w.status === "read_only",
  ).length;
  const totalPendingInvites = workspaces.reduce(
    (acc, w) => acc + w.pendingInvitationCount,
    0,
  );
  const activeRatio =
    workspaces.length > 0
      ? Math.round((activeCount / workspaces.length) * 100)
      : 0;

  return (
    <AppStudioFrame
      mode="control-plane"
      workspaceName="Control Plane"
      breadcrumbs={[{ label: "Platform Admin" }, { label: "Agency Workspaces" }]}
      memberships={
        me?.memberships.map((m) => ({
          id: m.id,
          workspaceName: m.workspaceName,
          workspaceSlug: m.workspaceSlug,
          role: m.role,
        })) ?? []
      }
      user={
        me
          ? {
              name: me.user.name,
              email: me.user.email,
              role: me.user.isPlatformAdmin ? "platform_admin" : undefined,
            }
          : null
      }
      headerActions={
        <Button
          variant="outline"
          size="sm"
          aria-label="Refresh"
          className="px-2.5 sm:px-3"
          onClick={() => void loadAll()}
        >
          <RefreshCwIcon data-icon="inline-start" />
          <span className="hidden sm:inline">Refresh</span>
        </Button>
      }
    >
      {loading ? (
        <div className="grid gap-5 lg:grid-cols-12">
          <Skeleton className="h-44 rounded-xl lg:col-span-7" />
          <Skeleton className="h-44 rounded-xl lg:col-span-5" />
          <Skeleton className="h-72 rounded-xl lg:col-span-12" />
        </div>
      ) : errorMsg ? (
        <Card className="max-w-lg border-t-2 border-t-studio-red">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertCircleIcon className="size-4 text-studio-red" />
              {me && !me.user.isPlatformAdmin
                ? "Studio Access Only"
                : "Platform Admin Access Required"}
            </CardTitle>
            <CardDescription>
              {me && !me.user.isPlatformAdmin
                ? "Your account belongs to a studio workspace, not the platform admin console."
                : errorMsg}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-3">
            {me && !me.user.isPlatformAdmin ? (
              <Button variant="brand" asChild>
                <Link href="/">Go to My Studios</Link>
              </Button>
            ) : (
              <>
                <Button variant="brand" asChild>
                  <Link href="/sign-in?redirect=/admin">Sign in as Platform Admin</Link>
                </Button>
                <Button variant="outline" asChild>
                  <Link href="/">Return to overview</Link>
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {/* Asymmetric Operational Header Bento */}
          <div className="grid gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-7 border-t-2 border-t-studio-red">
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h1 className="text-2xl font-semibold tracking-tight">
                      Agency Workspaces
                    </h1>
                    <CardDescription className="mt-1">
                      Provision tenant subdomains, verify setup fee status, and control active/read-only/suspended states.
                    </CardDescription>
                  </div>
                  <Badge variant="brand" className="studio-tabular">
                    {workspaces.length} agencies
                  </Badge>
                </div>
              </CardHeader>
              <CardContent>
                <div className="rounded-lg border border-border bg-background p-4">
                  <div className="flex items-center justify-between pb-2 text-xs">
                    <span className="text-muted-foreground">
                      Fleet operational status
                    </span>
                    <span className="studio-tabular font-mono text-foreground">
                      {activeCount} active · {readOnlyCount} read-only
                    </span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full border border-border bg-secondary">
                    <div
                      className="studio-hatch-red h-full transition-[width] duration-300"
                      style={{ width: `${activeRatio}%` }}
                    />
                  </div>
                </div>
              </CardContent>
              <CardFooter>
                <Dialog open={createOpen} onOpenChange={setCreateOpen}>
                  <DialogTrigger asChild>
                    <Button variant="brand">
                      <PlusIcon data-icon="inline-start" />
                      Provision agency
                    </Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Provision agency workspace</DialogTitle>
                      <DialogDescription>
                        Creates an isolated tenant workspace on <span className="font-mono">[slug].ROOT_DOMAIN</span> and dispatches an owner onboarding invite.
                      </DialogDescription>
                    </DialogHeader>

                    <form
                      onSubmit={handleCreateWorkspace}
                      className="flex flex-col gap-5"
                    >
                      <FieldGroup>
                        <Field>
                          <FieldLabel htmlFor="ws-name">Agency name</FieldLabel>
                          <Input
                            id="ws-name"
                            required
                            placeholder="Based Post Studio"
                            value={name}
                            onChange={(e) => handleNameChange(e.target.value)}
                          />
                        </Field>

                        <Field
                          data-invalid={
                            slug.length > 0 &&
                            !isValidWorkspaceSlug(slug.trim().toLowerCase())
                          }
                        >
                          <FieldLabel htmlFor="ws-slug">Subdomain slug</FieldLabel>
                          <Input
                            id="ws-slug"
                            required
                            placeholder="based-post"
                            value={slug}
                            onChange={(e) => setSlug(e.target.value.toLowerCase())}
                            aria-invalid={
                              slug.length > 0 &&
                              !isValidWorkspaceSlug(slug.trim().toLowerCase())
                            }
                            className="font-mono"
                          />
                          <FieldDescription>
                            Tenant URL:{" "}
                            <span className="font-mono text-foreground">
                              {slug || "slug"}.
                              {process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? "localhost"}
                            </span>
                          </FieldDescription>
                        </Field>

                        <div className="grid gap-4 sm:grid-cols-2">
                          <Field>
                            <FieldLabel htmlFor="ws-owner-name">
                              Owner name
                            </FieldLabel>
                            <Input
                              id="ws-owner-name"
                              required
                              placeholder="Lance Baker"
                              value={ownerName}
                              onChange={(e) => setOwnerName(e.target.value)}
                            />
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="ws-owner-email">
                              Owner email
                            </FieldLabel>
                            <Input
                              id="ws-owner-email"
                              type="email"
                              required
                              placeholder="owner@agency.com"
                              value={ownerEmail}
                              onChange={(e) => setOwnerEmail(e.target.value)}
                            />
                          </Field>
                        </div>

                        <Field>
                          <FieldLabel htmlFor="ws-setup-fee">
                            Setup fee status
                          </FieldLabel>
                          <Select
                            value={setupFeeStatus}
                            onValueChange={(v) =>
                              setSetupFeeStatus(v as SetupFeeStatus)
                            }
                          >
                            <SelectTrigger id="ws-setup-fee">
                              <SelectValue placeholder="Select setup fee state" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                {SETUP_FEE_STATUSES.map((statusOption) => (
                                  <SelectItem
                                    key={statusOption}
                                    value={statusOption}
                                  >
                                    {statusOption}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        </Field>

                        <Field orientation="horizontal">
                          <FieldContent>
                            <FieldLabel htmlFor="ws-payouts">
                              Enable editor payouts ledger
                            </FieldLabel>
                            <FieldDescription>
                              Opt-in per agency workspace for clip/task payout requests.
                            </FieldDescription>
                          </FieldContent>
                          <Switch
                            id="ws-payouts"
                            checked={payoutsEnabled}
                            onCheckedChange={setPayoutsEnabled}
                          />
                        </Field>
                      </FieldGroup>

                      <DialogFooter>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setCreateOpen(false)}
                        >
                          Cancel
                        </Button>
                        <Button type="submit" variant="brand" disabled={creating}>
                          {creating ? (
                            <>
                              <Spinner data-icon="inline-start" />
                              Provisioning...
                            </>
                          ) : (
                            "Provision workspace"
                          )}
                        </Button>
                      </DialogFooter>
                    </form>
                  </DialogContent>
                </Dialog>
              </CardFooter>
            </Card>

            <Card className="lg:col-span-5">
              <CardHeader>
                <CardTitle>Onboarding &amp; Access</CardTitle>
                <CardDescription>
                  Pending owner invitations and control-plane origin status.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">
                    Pending owner/team invites
                  </span>
                  <Badge variant="warning" className="studio-tabular">
                    {totalPendingInvites}
                  </Badge>
                </div>
                <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">
                    Isolated per-platform sessions
                  </span>
                  <StatusBadge status="enabled" />
                </div>
                <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">Control plane host</span>
                  <span className="truncate font-mono text-foreground">
                    {typeof window !== "undefined"
                      ? window.location.host
                      : "APP_DOMAIN"}
                  </span>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                Billing console
                <Badge variant="warning">
                  {billingRows.filter((row) => row.amountDueCents > 0).length}{" "}
                  with outstanding invoices
                </Badge>
              </CardTitle>
              <CardDescription>
                Storage, quota, amount due and payment status for every agency
                workspace.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {billingRows.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <CreditCardIcon />
                    </EmptyMedia>
                    <EmptyTitle>No agency billing records yet</EmptyTitle>
                    <EmptyDescription>
                      Rows appear once agency workspaces exist and invoices or
                      storage usage are recorded.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Agency</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Storage used</TableHead>
                      <TableHead>Amount due</TableHead>
                      <TableHead>Invoices</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {billingRows.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="font-medium">
                          <div className="truncate">{row.name}</div>
                          <div className="font-mono text-xs text-muted-foreground">
                            {row.slug}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              row.status === "active"
                                ? "success"
                                : row.status === "read_only"
                                  ? "warning"
                                  : "destructive"
                            }
                          >
                            {row.status}
                          </Badge>
                          <div className="mt-1 text-xs text-muted-foreground">
                            setup fee: {row.setupFeeStatus}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {(row.billedBytes / 1_000_000_000).toFixed(1)} GB /{" "}
                          {(row.storageQuotaBytes / 1_000_000_000).toFixed(0)} GB
                          <div className="text-muted-foreground">
                            {row.quotaState.percentUsed}% used
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {(row.amountDueCents / 100).toFixed(2)}{" "}
                          {row.currency}
                        </TableCell>
                        <TableCell className="text-xs">
                          {row.openInvoiceCount} open · {row.overdueInvoiceCount}{" "}
                          overdue
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                Access requests
                <Badge variant="warning">
                  {accessRequests.filter((item) => item.status === "pending").length}{" "}
                  pending
                </Badge>
              </CardTitle>
              <CardDescription>
                Public onboarding requests from the marketing site. Approving a
                request records the decision; provision the workspace separately.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {accessRequests.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <MailOpenIcon />
                    </EmptyMedia>
                    <EmptyTitle>No access requests yet</EmptyTitle>
                    <EmptyDescription>
                      Requests submitted from the marketing site or
                      /request-access will appear here for review.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Agency</TableHead>
                      <TableHead>Contact</TableHead>
                      <TableHead>Route</TableHead>
                      <TableHead>Team</TableHead>
                      <TableHead>Received</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {accessRequests.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell className="font-medium">
                          {item.agencyName}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col">
                            <span>{item.name}</span>
                            <span className="font-mono text-xs text-muted-foreground">
                              {item.email}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="capitalize">
                          {item.buyingRoute}
                        </TableCell>
                        <TableCell>{item.teamSize}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {new Date(item.createdAt).toLocaleDateString()}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              item.status === "approved"
                                ? "brand"
                                : item.status === "rejected"
                                  ? "destructive"
                                  : item.status === "archived"
                                    ? "outline"
                                    : "secondary"
                            }
                          >
                            {item.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          {item.status === "pending" ? (
                            <div className="flex justify-end gap-2">
                              <Button
                                size="sm"
                                variant="brand"
                                disabled={updatingAccessRequestId === item.id}
                                onClick={() =>
                                  void handleUpdateAccessRequest(item, "approved")
                                }
                              >
                                Approve
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={updatingAccessRequestId === item.id}
                                onClick={() =>
                                  void handleUpdateAccessRequest(item, "rejected")
                                }
                              >
                                Reject
                              </Button>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              Reviewed
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {lastCreatedInviteUrl ? (
            <Alert variant="success">
              <AlertTitle>Owner onboarding invite generated</AlertTitle>
              <AlertDescription className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <span className="truncate font-mono text-xs">
                  {lastCreatedInviteUrl}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(lastCreatedInviteUrl);
                    toast.success("Copied owner invite URL.");
                  }}
                >
                  <CopyIcon data-icon="inline-start" />
                  Copy link
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {workspaces.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Building2Icon />
                </EmptyMedia>
                <EmptyTitle>No agency workspaces yet</EmptyTitle>
                <EmptyDescription>
                  Provision your first post-production agency workspace to generate its subdomain and owner invitation.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button variant="brand" onClick={() => setCreateOpen(true)}>
                  <PlusIcon data-icon="inline-start" />
                  Provision agency
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <>
              {(() => {
                const problemWorkspaces = workspaces.filter(
                  (ws) =>
                    ws.status === "suspended" ||
                    ws.status === "read_only" ||
                    ws.setupFeeStatus === "pending",
                );
                if (problemWorkspaces.length === 0) return null;
                return (
                  <Card className="border-[#FF7356]/40 bg-[#141417]">
                    <CardHeader className="pb-2">
                      <CardTitle className="flex items-center gap-2 text-sm">
                        <AlertCircleIcon className="size-4 text-[#FF7356]" />
                        Workspaces needing attention ({problemWorkspaces.length})
                      </CardTitle>
                      <CardDescription>
                        Suspended, read-only, or pending setup fee agencies.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {problemWorkspaces.slice(0, 6).map((ws) => (
                        <div
                          key={ws.id}
                          className="flex items-center justify-between gap-3 rounded-xl bg-[#1B1B1F] px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-foreground">
                              {ws.name}
                            </p>
                            <p className="truncate text-[11px] text-muted-foreground">
                              {ws.status} · fee {ws.setupFeeStatus}
                            </p>
                          </div>
                          <Button variant="outline" size="sm" asChild>
                            <a
                              href={buildWorkspaceOrigin(ws.slug)}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Open
                            </a>
                          </Button>
                        </div>
                      ))}
                    </CardContent>
                  </Card>
                );
              })()}

              {/* Desktop Table */}
              <Card className="hidden md:block">
                <CardContent className="pt-2">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Workspace</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Setup Fee</TableHead>
                        <TableHead>Onboarding</TableHead>
                        <TableHead>Payouts</TableHead>
                        <TableHead className="text-right">Launch</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {workspaces.map((ws) => {
                        const onboardingPercent =
                          ws.memberCount > 0 ? 100 : 35;
                        const tenantUrl =
                          typeof window !== "undefined"
                            ? `${buildWorkspaceOrigin(ws.slug, window.location.origin)}/`
                            : `https://${ws.slug}/`;
                        return (
                          <TableRow key={ws.id}>
                            <TableCell>
                              <div className="flex flex-col">
                                <span className="font-medium text-foreground">
                                  {ws.name}
                                </span>
                                <span className="font-mono text-xs text-muted-foreground">
                                  {ws.slug}
                                </span>
                              </div>
                            </TableCell>
                            <TableCell>
                              <Select
                                value={ws.status}
                                disabled={updatingId === ws.id}
                                onValueChange={(v) =>
                                  void handleStatusChange(ws, v as WorkspaceStatus)
                                }
                              >
                                <SelectTrigger size="sm" className="w-36">
                                  <StatusBadge status={ws.status} />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectGroup>
                                    {WORKSPACE_STATUSES.map((st) => (
                                      <SelectItem key={st} value={st}>
                                        {st}
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                </SelectContent>
                              </Select>
                            </TableCell>
                            <TableCell>
                              <Select
                                value={ws.setupFeeStatus}
                                disabled={updatingId === ws.id}
                                onValueChange={(v) =>
                                  void handleToggleSetupFee(
                                    ws,
                                    v as SetupFeeStatus,
                                  )
                                }
                              >
                                <SelectTrigger size="sm" className="w-32">
                                  <StatusBadge status={ws.setupFeeStatus} />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectGroup>
                                    {SETUP_FEE_STATUSES.map((sf) => (
                                      <SelectItem key={sf} value={sf}>
                                        {sf}
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                </SelectContent>
                              </Select>
                            </TableCell>
                            <TableCell>
                              <div className="flex w-36 flex-col gap-1.5">
                                <div className="studio-tabular flex items-center justify-between text-xs text-muted-foreground">
                                  <span>{ws.memberCount} seats</span>
                                  <span>{ws.pendingInvitationCount} open</span>
                                </div>
                                <div className="h-1.5 w-full overflow-hidden rounded-full border border-border bg-secondary">
                                  <div
                                    className="studio-hatch h-full"
                                    style={{ width: `${onboardingPercent}%` }}
                                  />
                                </div>
                              </div>
                            </TableCell>
                            <TableCell>
                              <Switch
                                aria-label={`Toggle payouts for ${ws.name}`}
                                checked={ws.payoutsEnabled}
                                disabled={updatingId === ws.id}
                                onCheckedChange={(checked) =>
                                  void handleTogglePayouts(ws, checked)
                                }
                              />
                            </TableCell>
                            <TableCell className="text-right">
                              <Button variant="outline" size="sm" asChild>
                                <a href={tenantUrl}>
                                  Open
                                  <ExternalLinkIcon data-icon="inline-end" />
                                </a>
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>

              {/* Mobile Card List */}
              <div className="flex flex-col gap-3 md:hidden">
                {workspaces.map((ws) => {
                  const tenantUrl =
                    typeof window !== "undefined"
                      ? `${buildWorkspaceOrigin(ws.slug, window.location.origin)}/`
                      : `https://${ws.slug}/`;
                  return (
                  <Card key={ws.id}>
                    <CardHeader>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <CardTitle className="truncate">{ws.name}</CardTitle>
                          <CardDescription className="font-mono text-xs">
                            {ws.slug}
                          </CardDescription>
                        </div>
                        <StatusBadge status={ws.status} />
                      </div>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-4">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <StatusBadge status={ws.setupFeeStatus} />
                        <Badge variant="secondary" className="studio-tabular">
                          {ws.memberCount} members
                        </Badge>
                        <Badge variant="outline" className="studio-tabular">
                          {ws.pendingInvitationCount} pending
                        </Badge>
                      </div>

                      <Field>
                        <FieldLabel>Workspace status</FieldLabel>
                        <Select
                          value={ws.status}
                          disabled={updatingId === ws.id}
                          onValueChange={(v) =>
                            void handleStatusChange(ws, v as WorkspaceStatus)
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              {WORKSPACE_STATUSES.map((st) => (
                                <SelectItem key={st} value={st}>
                                  {st}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </Field>

                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">
                          Editor payouts
                        </span>
                        <Switch
                          aria-label={`Toggle payouts for ${ws.name}`}
                          checked={ws.payoutsEnabled}
                          disabled={updatingId === ws.id}
                          onCheckedChange={(checked) =>
                            void handleTogglePayouts(ws, checked)
                          }
                        />
                      </div>

                      <Button variant="outline" size="sm" asChild>
                        <a href={tenantUrl}>
                          Open studio subdomain
                          <ExternalLinkIcon data-icon="inline-end" />
                        </a>
                      </Button>
                    </CardContent>
                  </Card>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* Suspend Confirmation */}
      <AlertDialog
        open={Boolean(suspendTarget)}
        onOpenChange={(open) => {
          if (!open) setSuspendTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Suspend {suspendTarget?.name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Suspending immediately blocks all studio and client portal access for{" "}
              <span className="font-mono text-foreground">
                {suspendTarget?.slug}
              </span>
              . Use <span className="font-mono">read_only</span> instead if you want view/playback access preserved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmSuspend()}>
              Suspend workspace
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppStudioFrame>
  );
}

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
}
