import type { Metadata } from "next";
import { headers } from "next/headers";
import { SecuritySettingsClient } from "@/components/settings/security-settings-client";
import { resolveHostContext } from "@/lib/tenant";

export const metadata: Metadata = { title: "Security settings" };

export default async function SecuritySettingsPage() {
  const hdrs = await headers();
  const hostCtx = resolveHostContext(
    hdrs.get("x-forwarded-host") ?? hdrs.get("host"),
  );

  return (
    <SecuritySettingsClient
      initialMode={hostCtx.mode}
      initialTenantSlug={hostCtx.slug}
    />
  );
}
