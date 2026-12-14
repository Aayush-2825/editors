import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { WorkspaceHomeClient } from "@/components/home/workspace-home-client";
import { MarketingLanding } from "@/components/marketing/marketing-landing";
import { isLinkErrorCode } from "@/lib/auth-errors";
import { resolveHostContext } from "@/lib/tenant";

export const metadata: Metadata = {
  title: "Codec Studio | From brief to final video",
  description:
    "Keep video projects, client review, team workflows, and delivery in one agency workspace.",
};

export default async function HomePage({
  searchParams,
}: {
  searchParams?: Promise<{ error?: string }>;
}) {
  const params = searchParams ? await searchParams : {};
  if (params.error) {
    const destPath = isLinkErrorCode(params.error)
      ? "/auth/link-expired"
      : "/sign-in";
    redirect(`${destPath}?error=${encodeURIComponent(params.error)}`);
  }

  const hdrs = await headers();
  const hostCtx = resolveHostContext(
    hdrs.get("x-forwarded-host") ?? hdrs.get("host"),
  );

  if (hostCtx.mode === "control-plane") {
    const cookieStore = await cookies();
    const hasSessionCookie = Boolean(
      cookieStore.get("better-auth.session_token")?.value ||
        cookieStore.get("__Secure-better-auth.session_token")?.value,
    );
    if (!hasSessionCookie) {
      return <MarketingLanding />;
    }
  }

  return (
    <WorkspaceHomeClient
      mode={hostCtx.mode}
      tenantSlug={hostCtx.slug}
    />
  );
}
