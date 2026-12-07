import { headers } from "next/headers";
import { WorkspaceHomeClient } from "@/components/home/workspace-home-client";
import { resolveHostContext } from "@/lib/tenant";

export default async function HomePage() {
  const hdrs = await headers();
  const hostCtx = resolveHostContext(
    hdrs.get("x-forwarded-host") ?? hdrs.get("host"),
  );

  return (
    <WorkspaceHomeClient
      mode={hostCtx.mode}
      tenantSlug={hostCtx.slug}
    />
  );
}
