"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircle2Icon,
  CopyIcon,
  DownloadIcon,
  KeyRoundIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import type { ConsentType } from "@repo/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  InputOTP,
  Separator,
  Skeleton,
  Spinner,
  Switch,
  toast,
} from "@repo/ui";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusLabel } from "@/components/ui/status-label";
import { TonalPanel } from "@/components/ui/tonal-panel";
import { TotpQrCode } from "@/components/auth/totp-qr";
import { ClientPortalShell } from "@/components/shell/client-portal-shell";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { SettingsPanes } from "@/components/settings/settings-panes";
import { api, type MeResponse } from "@/lib/api-client";
import { authClient, hasActiveSession } from "@/lib/auth-client";
import { resolveHostContext } from "@/lib/tenant";
import { errorCopy, CopyError } from "@/lib/reason-copy";
import { authErrorMessage } from "@/lib/auth-errors";

const CONSENT_ITEMS: Array<{
  type: ConsentType;
  title: string;
  description: string;
}> = [
  {
    type: "dpdp_processing",
    title: "Core Workspace & DPDP Processing",
    description:
      "Allow storing workspace membership, review attribution, and security audit trails.",
  },
  {
    type: "reply_notifications",
    title: "Review Reply Notifications",
    description:
      "Receive email notifications for replies on video comments and approvals.",
  },
  {
    type: "marketing_email",
    title: "Product Release Notes",
    description:
      "Occasional studio platform changelog updates and new workflow announcements.",
  },
];

export function SecuritySettingsClient({
  initialMode,
  initialTenantSlug,
}: {
  initialMode: "control-plane" | "tenant";
  initialTenantSlug: string | null;
}) {
  const router = useRouter();
  const [hostMode, setHostMode] = React.useState<"control-plane" | "tenant">(
    initialMode,
  );
  const [workspaceName, setWorkspaceName] = React.useState(
    initialTenantSlug ?? "Codec Studio",
  );
  const [me, setMe] = React.useState<MeResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  // 2FA state
  const [setupPassword, setSetupPassword] = React.useState("");
  const [totpUri, setTotpUri] = React.useState<string | null>(null);
  const [backupCodes, setBackupCodes] = React.useState<string[]>([]);
  const [verifyCode, setVerifyCode] = React.useState("");
  const [disablePassword, setDisablePassword] = React.useState("");
  const [tfaPending, setTfaPending] = React.useState(false);

  // GDPR state
  const [exporting, setExporting] = React.useState(false);
  const [lastExportSummary, setLastExportSummary] = React.useState<string | null>(
    null,
  );
  const [deleteConfirmText, setDeleteConfirmText] = React.useState("");
  const [deleting, setDeleting] = React.useState(false);
  const [consentPending, setConsentPending] = React.useState<string | null>(
    null,
  );

  const fetchSecurityData = React.useCallback(async () => {
    const ctx = resolveHostContext(window.location.host);
    const signedIn = await hasActiveSession();
    if (!signedIn) {
      throw new CopyError("Sign in to manage account security settings.");
    }
    const data = await api.getMe();
    return { ctx, data };
  }, []);

  const loadData = React.useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const { ctx, data } = await fetchSecurityData();
      setHostMode(ctx.mode);
      if (ctx.mode === "tenant" && ctx.slug) {
        setWorkspaceName(ctx.slug);
      }
      setMe(data);
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Sign in to manage account security settings."),
      );
    } finally {
      setLoading(false);
    }
  }, [fetchSecurityData]);

  React.useEffect(() => {
    let active = true;
    fetchSecurityData()
      .then(({ ctx, data }) => {
        if (!active) return;
        setHostMode(ctx.mode);
        if (ctx.mode === "tenant" && ctx.slug) {
          setWorkspaceName(ctx.slug);
        }
        setMe(data);
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(
          errorCopy(err, "Sign in to manage account security settings."),
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchSecurityData]);

  const handleEnableTwoFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    setTfaPending(true);
    try {
      const res = await authClient.twoFactor.enable({
        password: setupPassword,
      });
      if (res.error) {
        toast.error(authErrorMessage(res.error, "Could not start 2FA enrollment."));
        return;
      }
      const data = res.data as {
        totpURI?: string;
        backupCodes?: string[];
      } | null;
      if (data?.totpURI) {
        setTotpUri(data.totpURI);
        setBackupCodes(data.backupCodes ?? []);
        setSetupPassword("");
        toast("Scan the QR code and confirm with a 6-digit code.");
      }
    } catch (err) {
      toast.error(
        errorCopy(err, "2FA initialization failed."),
      );
    } finally {
      setTfaPending(false);
    }
  };

  const handleVerifyEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    setTfaPending(true);
    try {
      const res = await authClient.twoFactor.verifyTotp({
        code: verifyCode.trim(),
      });
      if (res.error) {
        toast.error(authErrorMessage(res.error, "Invalid 6-digit verification code."));
        return;
      }
      setTotpUri(null);
      setVerifyCode("");
      toast.success("Two-factor authentication is now enabled.");
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not verify TOTP code."),
      );
    } finally {
      setTfaPending(false);
    }
  };

  const handleDisableTwoFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    setTfaPending(true);
    try {
      const res = await authClient.twoFactor.disable({
        password: disablePassword,
      });
      if (res.error) {
        toast.error(authErrorMessage(res.error, "Could not disable 2FA."));
        return;
      }
      setDisablePassword("");
      setBackupCodes([]);
      toast.success("Two-factor authentication disabled.");
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Failed to disable 2FA."),
      );
    } finally {
      setTfaPending(false);
    }
  };

  const handleRegenerateBackupCodes = async () => {
    if (!disablePassword) {
      toast.error("Enter your current password first to regenerate backup codes.");
      return;
    }
    setTfaPending(true);
    try {
      const res = await authClient.twoFactor.generateBackupCodes({
        password: disablePassword,
      });
      if (res.error) {
        toast.error(authErrorMessage(res.error, "Could not regenerate backup codes."));
        return;
      }
      const data = res.data as { backupCodes?: string[] } | null;
      setBackupCodes(data?.backupCodes ?? []);
      toast.success("Generated fresh backup codes.");
    } finally {
      setTfaPending(false);
    }
  };

  const handleConsentToggle = async (
    consentType: ConsentType,
    granted: boolean,
  ) => {
    setConsentPending(consentType);
    try {
      await api.recordConsent({
        consentType,
        granted,
        policyVersion: "2026-11",
      });
      toast.success("Privacy preference recorded.");
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not update consent."),
      );
    } finally {
      setConsentPending(null);
    }
  };

  const handleExportData = async () => {
    setExporting(true);
    try {
      const payload = await api.exportMyData();
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `studio-gdpr-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);

      setLastExportSummary(
        `Exported ${payload.memberships.length} workspace memberships, ${payload.consents.length} consent records, and ${payload.recentAuditLogs.length} audit events.`,
      );
      toast.success("GDPR / DPDP data export downloaded.");
    } catch (err) {
      toast.error(
        errorCopy(err, "Failed to export account data."),
      );
    } finally {
      setExporting(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleting(true);
    try {
      const result = await api.deleteMyAccount();
      toast.success(
        `Account anonymized (${result.revokedSessions} session(s) revoked).`,
      );
      router.push("/sign-in");
      router.refresh();
    } catch (err) {
      const msg =
        errorCopy(err, "Could not delete account.");
      toast.error(msg);
    } finally {
      setDeleting(false);
    }
  };

  const latestConsentState = (type: ConsentType): boolean => {
    const match = me?.consents.find((c) => c.consentType === type);
    return match?.granted ?? false;
  };

  const activeMembership = me?.memberships.find(
    (m) => m.workspaceSlug === workspaceName,
  );

  const bodyContent = loading ? (
    <div className="flex flex-col gap-5 max-w-4xl">
      <Skeleton className="h-48 w-full rounded-panel" />
      <Skeleton className="h-48 w-full rounded-panel" />
    </div>
  ) : errorMsg || !me ? (
    <TonalPanel className="mt-4 flex max-w-lg flex-col items-start gap-3 p-4">
      <h1 className="text-section text-fg-strong">Authentication required</h1>
      <p className="text-body-sm text-fg-secondary">{errorMsg}</p>
      <Link href="/sign-in?redirect=/settings/security" className={flatButtonVariants({ variant: "primary" })}>
        Sign in to manage security
      </Link>
    </TonalPanel>
  ) : (
    <div className="flex max-w-4xl flex-col gap-4 pt-4">
      <div>
        <h1 className="text-h1 tracking-heading">
          Account Security &amp; Compliance
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage two-factor authentication, GDPR/DPDP consents, data portability exports, and PII anonymization.
        </p>
      </div>

      {/* 2FA TOTP Card */}
      <TonalPanel className="flex flex-col gap-3 p-4">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-section text-fg-strong">
                <ShieldCheckIcon className="size-4 text-primary" />
                Two-Factor Authentication (TOTP)
              </h2>
              <p className="text-body-sm text-fg-secondary">
                Protect your studio credentials with an authenticator app and single-use backup codes.
              </p>
            </div>
            <StatusLabel
              status={me.user.twoFactorEnabled ? "success" : "neutral"}
              label={me.user.twoFactorEnabled ? "Enabled" : "Disabled"}
            />
          </div>
        </div>

        <div className="flex flex-col gap-5">
          {!me.user.twoFactorEnabled && !totpUri ? (
            <form
              onSubmit={handleEnableTwoFactor}
              className="flex flex-col gap-4 sm:max-w-md"
            >
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="tfa-enable-password">
                    Confirm current password
                  </FieldLabel>
                  <Input flat
                    id="tfa-enable-password"
                    type="password"
                    required
                    placeholder="Enter password to generate TOTP secret"
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    disabled={tfaPending}
                  />
                </Field>
              </FieldGroup>
              <div>
                <Button flat
                  type="submit"
                  inert={tfaPending || !setupPassword}
                >
                  {tfaPending ? (
                    <>
                      <Spinner className="size-4" />
                      Generating secret...
                    </>
                  ) : (
                    <>
                      <KeyRoundIcon className="size-4" />
                      Set up authenticator app
                    </>
                  )}
                </Button>
              </div>
            </form>
          ) : null}

          {totpUri ? (
            <div className="flex flex-col gap-5 border-t border-subtle pt-4">
              <div className="flex flex-col gap-5 md:flex-row md:items-start">
                <TotpQrCode uri={totpUri} />
                <div className="flex min-w-0 flex-1 flex-col gap-4">
                  <div>
                    <h3 className="text-sm font-semibold">
                      1. Scan QR code in 1Password, Authy, or Google Authenticator
                    </h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Or copy the provisioning URI manually:
                    </p>
                    <div className="mt-2 flex items-center gap-2">
                      <Input flat
                        readOnly
                        aria-label="Provisioning URI"
                        value={totpUri}
                        className="font-mono text-xs"
                      />
                      <Button flat
                        type="button"
                        variant="secondary"
                        size="icon"
                        aria-label="Copy TOTP URI"
                        onClick={() => {
                          void navigator.clipboard.writeText(totpUri);
                          toast.success("Copied TOTP URI.");
                        }}
                      >
                        <CopyIcon />
                      </Button>
                    </div>
                  </div>

                  <form
                    onSubmit={handleVerifyEnrollment}
                    className="flex flex-col gap-3"
                  >
                    <FieldGroup>
                      <Field>
                        <FieldLabel htmlFor="enroll-otp">
                          2. Enter 6-digit code to activate
                        </FieldLabel>
                        <InputOTP
                          id="enroll-otp"
                          value={verifyCode}
                          onChange={setVerifyCode}
                          disabled={tfaPending}
                        />
                      </Field>
                    </FieldGroup>
                    <div className="flex flex-wrap gap-2">
                      <Button flat
                        type="submit"
                        inert={tfaPending || verifyCode.length < 6}
                      >
                        {tfaPending ? (
                          <Spinner className="size-4" />
                        ) : (
                          <CheckCircle2Icon className="size-4" />
                        )}
                        Verify &amp; enable 2FA
                      </Button>
                      <Button flat
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          setTotpUri(null);
                          setVerifyCode("");
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                </div>
              </div>
            </div>
          ) : null}

          {backupCodes.length > 0 ? (
            <div className="flex flex-col gap-3 border-t border-subtle pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-foreground">
                    Save your recovery backup codes
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Each code works once if you lose access to your authenticator device.
                  </p>
                </div>
                <Button flat
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    void navigator.clipboard.writeText(
                      backupCodes.join("\n"),
                    );
                    toast.success("Copied all backup codes.");
                  }}
                >
                  <CopyIcon className="size-4" />
                  Copy all
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {backupCodes.map((code) => (
                  <div
                    key={code}
                    className="py-1 font-mono text-mono text-fg-primary tabular-nums"
                  >
                    {code}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {me.user.twoFactorEnabled ? (
            <form
              onSubmit={handleDisableTwoFactor}
              className="flex flex-col gap-4 border-t border-border pt-4 sm:max-w-md"
            >
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="tfa-manage-password">
                    Password (required to rotate backup codes or disable 2FA)
                  </FieldLabel>
                  <Input flat
                    id="tfa-manage-password"
                    type="password"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    placeholder="Current password"
                    disabled={tfaPending}
                  />
                </Field>
              </FieldGroup>
              <div className="flex flex-wrap gap-2">
                <Button flat
                  type="button"
                  variant="secondary"
                  size="sm"
                  inert={tfaPending || !disablePassword}
                  onClick={handleRegenerateBackupCodes}
                >
                  Regenerate backup codes
                </Button>
                <Button flat
                  type="submit"
                  variant="destructive"
                  size="sm"
                  inert={tfaPending || !disablePassword}
                >
                  Disable 2FA
                </Button>
              </div>
            </form>
          ) : null}
        </div>
      </TonalPanel>

      {/* GDPR / DPDP Consents */}
      <TonalPanel className="flex flex-col gap-3 p-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-section text-fg-strong">Privacy &amp; Consent Preferences (GDPR / DPDP)</h2>
          <p className="text-body-sm text-fg-secondary">
            Every toggle appends an immutable, timestamped consent record to your compliance trail.
          </p>
        </div>
        <div className="flex flex-col gap-4">
          {CONSENT_ITEMS.map((item, idx) => {
            const granted = latestConsentState(item.type);
            return (
              <React.Fragment key={item.type}>
                {idx > 0 ? <Separator /> : null}
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor={`consent-${item.type}`}>
                      {item.title}
                    </FieldLabel>
                    <FieldDescription>{item.description}</FieldDescription>
                  </FieldContent>
                  <Switch
                    id={`consent-${item.type}`}
                    checked={granted}
                    disabled={consentPending === item.type}
                    onCheckedChange={(next) =>
                      void handleConsentToggle(item.type, next)
                    }
                  />
                </Field>
              </React.Fragment>
            );
          })}
        </div>
      </TonalPanel>

      {/* Data Export + Account Deletion */}
      <div className="grid gap-5 md:grid-cols-2">
        <TonalPanel className="flex flex-col gap-3 p-4">
          <div className="flex flex-col gap-1">
            <h2 className="flex items-center gap-2 text-section text-fg-strong">
              <DownloadIcon className="size-4 text-primary" />
              Personal Data Export
            </h2>
            <p className="text-body-sm text-fg-secondary">
              Download a structured JSON bundle of your profile, workspace memberships, consents, and recent audit activity.
            </p>
          </div>
          <div>
            {lastExportSummary ? (
              <p role="status" className="text-body-sm text-status-success-fg">
                Export complete. {lastExportSummary}
              </p>
            ) : null}
          </div>
          <div className="mt-auto">
            <Button flat
              variant="secondary"
              onClick={handleExportData}
              inert={exporting}
            >
              {exporting ? (
                <>
                  <Spinner className="size-4" />
                  Preparing JSON...
                </>
              ) : (
                <>
                  <DownloadIcon className="size-4" />
                  Export JSON archive
                </>
              )}
            </Button>
          </div>
        </TonalPanel>

        <TonalPanel className="flex flex-col gap-3 p-4">
          <div className="flex flex-col gap-1">
            <h2 className="flex items-center gap-2 text-section text-status-urgent-fg">
              <ShieldAlertIcon className="size-4" />
              Delete &amp; Anonymize Account
            </h2>
            <p className="text-body-sm text-fg-secondary">
              Permanently strips your name, email, credentials, and 2FA secrets while preserving workspace audit integrity.
            </p>
          </div>
          <div>
            <p className="text-body-sm text-fg-secondary">
              <span className="text-status-urgent-fg">Irreversible action.</span> Sole agency owners must transfer ownership to
              another member before anonymizing their account.
            </p>
          </div>
          <div className="mt-auto">
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button flat variant="destructive">
                  <Trash2Icon className="size-4" />
                  Delete account
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Anonymize your studio account?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    This revokes all active sessions, deletes your login credentials, and replaces your profile with{" "}
                    <span className="font-mono text-foreground">
                      Deleted User
                    </span>
                    . Type <span className="font-mono text-foreground">DELETE</span> below to confirm.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="confirm-delete-input">
                      Confirmation
                    </FieldLabel>
                    <Input flat
                      id="confirm-delete-input"
                      placeholder="DELETE"
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      className="font-mono"
                    />
                  </Field>
                </FieldGroup>
                <AlertDialogFooter>
                  <AlertDialogCancel
                    onClick={() => setDeleteConfirmText("")}
                  >
                    Cancel
                  </AlertDialogCancel>
                  <AlertDialogAction
                    disabled={deleteConfirmText !== "DELETE" || deleting}
                    onClick={(e) => {
                      e.preventDefault();
                      void handleDeleteAccount();
                    }}
                  >
                    {deleting ? "Anonymizing..." : "Permanently delete"}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </TonalPanel>
      </div>
    </div>
  );

  if (hostMode === "tenant" && activeMembership?.role === "client_reviewer") {
    return (
      <ClientPortalShell
        workspaceName={activeMembership.workspaceName}
        workspaceStatus={activeMembership.workspaceStatus}
        user={me ? { name: me.user.name, email: me.user.email } : null}
      >
        {bodyContent}
      </ClientPortalShell>
    );
  }

  return (
    <AppStudioFrame
      density="comfortable"
      mode={hostMode}
      workspaceName={activeMembership?.workspaceName ?? workspaceName}
      workspaceStatus={activeMembership?.workspaceStatus}
      breadcrumbs={[{ label: "Security & Privacy" }]}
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
              role:
                activeMembership?.role ??
                (me.user.isPlatformAdmin ? "platform_admin" : undefined),
            }
          : null
      }
    >
      <SettingsPanes current="security">{bodyContent}</SettingsPanes>
    </AppStudioFrame>
  );
}
