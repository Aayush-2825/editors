"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  BellIcon,
  ClockIcon,
  MailIcon,
  MessageSquareIcon,
  ThumbsUpIcon,
} from "lucide-react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Skeleton,
  Switch,
  toast,
} from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { SettingsPanes } from "@/components/settings/settings-panes";
import { api, type MeResponse, type NotificationPreferencesRow } from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";

const HOURS = Array.from({ length: 24 }, (_, index) => ({
  value: String(index),
  label: `${String(index).padStart(2, "0")}:00`,
}));

export function NotificationSettingsClient({
  initialMode,
  initialTenantSlug,
}: {
  initialMode: "control-plane" | "tenant";
  initialTenantSlug: string | null;
}) {
  const router = useRouter();
  const [hostMode] = React.useState(initialMode);
  const [tenantSlug] = React.useState(initialTenantSlug);
  const [me, setMe] = React.useState<MeResponse | null>(null);
  const [preferences, setPreferences] =
    React.useState<NotificationPreferencesRow | null>(null);
  const [allowed, setAllowed] = React.useState<string[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const signedIn = await hasActiveSession();
        if (!signedIn || !active) return;
        const meRes = await api.getMe();
        if (!active) return;
        setMe(meRes);
        const slug =
          tenantSlug ?? meRes.memberships[0]?.workspaceSlug ?? null;
        if (!slug) return;
        const prefs = await api.getNotificationPreferences(slug);
        if (!active) return;
        setPreferences(prefs.preferences);
        setAllowed(prefs._perm.actions);
      } catch {
        // Fall back to the empty state; the page stays usable.
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [tenantSlug]);

  const activeMembership = React.useMemo(() => {
    if (!me) return null;
    if (!tenantSlug) return me.memberships[0] ?? null;
    return (
      me.memberships.find((m) => m.workspaceSlug === tenantSlug) ??
      me.memberships[0] ??
      null
    );
  }, [me, tenantSlug]);

  const patchPreferences = async (patch: Partial<
    Pick<
      NotificationPreferencesRow,
      "emailApprovals" | "emailMentions" | "emailDailyDigest" | "quietHoursStart" | "quietHoursEnd"
    >
  >) => {
    const slug = tenantSlug ?? activeMembership?.workspaceSlug ?? null;
    if (!slug) return;
    setSaving(true);
    try {
      const res = await api.updateNotificationPreferences(patch, slug);
      setPreferences(res.preferences);
      setAllowed(res._perm.actions);
      toast.success("Notification preferences saved.");
    } catch {
      toast.error("Could not save notification preferences.");
    } finally {
      setSaving(false);
    }
  };

  const canManage = allowed.includes("manage_notifications");
  const quietHoursStart = preferences?.quietHoursStart ?? null;
  const quietHoursEnd = preferences?.quietHoursEnd ?? null;

  const toggleRow = (
    id: string,
    title: string,
    description: string,
    icon: React.ReactNode,
    checked: boolean,
    onChange: (value: boolean) => void,
  ) => (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 text-muted-foreground">{icon}</span>
        <div>
          <label htmlFor={id} className="text-sm font-medium text-foreground">
            {title}
          </label>
          <p id={`${id}-description`} className="mt-1 text-xs text-muted-foreground">
            {description}
          </p>
        </div>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-description`}
        checked={checked}
        disabled={saving || loading || !canManage}
        onCheckedChange={(value) => onChange(Boolean(value))}
      />
    </div>
  );

  return (
    <AppStudioFrame
      density="comfortable"
      mode={hostMode}
      workspaceName={activeMembership?.workspaceName ?? "Workspace"}
      workspaceStatus={activeMembership?.workspaceStatus}
      pageTitle="Notification Settings"
      breadcrumbs={[{ label: "Settings" }, { label: "Notifications" }]}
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
              role: me.user.isPlatformAdmin ? ("platform_admin" as const) : undefined,
            }
          : null
      }
    >
      <SettingsPanes current="notifications">
      <div className="mx-auto w-full max-w-3xl space-y-6">
        <header>
          <h1 className="text-lg font-semibold text-foreground">
            Notification Settings
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Choose which updates reach you in the workspace and which of them
            also arrive by email. In-app notifications are always recorded
            against your workspace account.
          </p>
        </header>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <BellIcon className="size-4" />
              In-app notifications
            </CardTitle>
            <CardDescription>
              Mentions, approvals, client change requests, review feedback and
              payout updates appear here as soon as they happen.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs text-muted-foreground">
            <p>
              The bell icon in the top bar shows every unread notification and
              lets you open the item that triggered it.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => router.push("/chat")}
            >
              <MessageSquareIcon className="size-3.5" />
              Open chat
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <MailIcon className="size-4" />
              Email delivery
            </CardTitle>
            <CardDescription>
              Email is asynchronous and deduplicated, so one event never
              produces two emails.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="space-y-3">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : (
              <FieldGroup>
                <div className="divide-y divide-border">
                  {toggleRow(
                    "email-approvals",
                    "Approvals and review feedback",
                    "Video approvals, change requests, timestamped comments and assigned tasks.",
                    <ThumbsUpIcon className="size-4" />,
                    preferences?.emailApprovals ?? true,
                    (value) => void patchPreferences({ emailApprovals: value }),
                  )}
                  {toggleRow(
                    "email-mentions",
                    "Mentions and direct messages",
                    "When someone @mentions you or sends you a direct message.",
                    <MessageSquareIcon className="size-4" />,
                    preferences?.emailMentions ?? true,
                    (value) => void patchPreferences({ emailMentions: value }),
                  )}
                  {toggleRow(
                    "email-digest",
                    "Daily deadline digest",
                    "A morning summary of due work, overdue tasks and waiting reviews.",
                    <ClockIcon className="size-4" />,
                    preferences?.emailDailyDigest ?? true,
                    (value) => void patchPreferences({ emailDailyDigest: value }),
                  )}
                </div>

                <Separator />

                <Field>
                  <FieldTitle>Quiet hours</FieldTitle>
                  <FieldDescription>
                    No notification emails are sent during quiet hours. In-app
                    notifications are never suppressed, and billing and storage
                    alerts always reach the billing contact.
                  </FieldDescription>
                  <FieldContent>
                    <div className="flex flex-wrap items-center gap-3">
                      <Select
                        value={
                          quietHoursStart === null
                            ? "off"
                            : String(quietHoursStart)
                        }
                        disabled={saving || !canManage}
                        onValueChange={(value) =>
                          void patchPreferences({
                            quietHoursStart: value === "off" ? null : Number(value),
                            quietHoursEnd:
                              value === "off"
                                ? null
                                : (quietHoursEnd ?? (Number(value) + 8) % 24),
                          })
                        }
                      >
                        <SelectTrigger className="w-36" aria-label="Quiet hours start">
                          <SelectValue placeholder="Off" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="off">Off</SelectItem>
                          {HOURS.map((hour) => (
                            <SelectItem key={hour.value} value={hour.value}>
                              {hour.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <span className="text-xs text-muted-foreground">to</span>
                      <Select
                        value={
                          quietHoursEnd === null ? "off" : String(quietHoursEnd)
                        }
                        disabled={saving || !canManage || quietHoursStart === null}
                        onValueChange={(value) =>
                          void patchPreferences({
                            quietHoursEnd: value === "off" ? null : Number(value),
                          })
                        }
                      >
                        <SelectTrigger className="w-36" aria-label="Quiet hours end">
                          <SelectValue placeholder="Off" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="off">Off</SelectItem>
                          {HOURS.map((hour) => (
                            <SelectItem key={hour.value} value={hour.value}>
                              {hour.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </FieldContent>
                </Field>
              </FieldGroup>
            )}
          </CardContent>
        </Card>
      </div>
      </SettingsPanes>
    </AppStudioFrame>
  );
}
