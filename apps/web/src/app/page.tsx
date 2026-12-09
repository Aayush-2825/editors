import type { Metadata } from "next";
import { headers } from "next/headers";
import { WorkspaceHomeClient } from "@/components/home/workspace-home-client";
import { MarketingLanding } from "@/components/marketing/marketing-landing";
import { resolveHostContext } from "@/lib/tenant";

export const metadata: Metadata = {
  title: "Codec Studio | From brief to final video",
  description:
    "Keep video projects, client review, team workflows, and delivery in one agency workspace.",
};

export default async function HomePage() {
  const hdrs = await headers();
  const hostCtx = resolveHostContext(
    hdrs.get("x-forwarded-host") ?? hdrs.get("host"),
  );

  if (hostCtx.mode === "control-plane") {
    return <MarketingLanding />;
  }

  return (
    <WorkspaceHomeClient
      mode={hostCtx.mode}
      tenantSlug={hostCtx.slug}
    />
  );
}
