import type { Metadata } from "next";
import { headers } from "next/headers";
import { NotificationSettingsClient } from "@/components/settings/notification-settings-client";
import { resolveHostContext } from "@/lib/tenant";

export const metadata: Metadata = { title: "Notification settings" };

export default async function NotificationSettingsPage() {
  const hdrs = await headers();
  const hostCtx = resolveHostContext(
    hdrs.get("x-forwarded-host") ?? hdrs.get("host"),
  );

  return (
    <NotificationSettingsClient
      initialMode={hostCtx.mode}
      initialTenantSlug={hostCtx.slug}
    />
  );
}
