import { Suspense } from "react";
import { headers } from "next/headers";
import Link from "next/link";
import { Spinner } from "@repo/ui";
import { AuthFrame } from "@/components/auth/auth-frame";
import { LinkExpiredView } from "@/components/auth/link-expired-view";
import { resolveHostContext } from "@/lib/tenant";

export default async function LinkExpiredPage() {
  const hdrs = await headers();
  const hostCtx = resolveHostContext(
    hdrs.get("x-forwarded-host") ?? hdrs.get("host"),
  );

  return (
    <AuthFrame
      title="Link expired"
      subtitle="Request a fresh single-use link to continue."
      workspaceSlug={hostCtx.slug}
      footer={
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Link
            href="/sign-in"
            className="text-foreground underline-offset-4 hover:underline"
          >
            Back to sign in
          </Link>
          <span aria-hidden="true" className="text-tertiary-foreground">
            ·
          </span>
          <Link
            href="/verify-email"
            className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            Verify email
          </Link>
        </div>
      }
    >
      <Suspense
        fallback={
          <div className="flex items-center gap-3 py-4 text-sm text-muted-foreground">
            <Spinner />
            <span>Loading recovery options...</span>
          </div>
        }
      >
        <LinkExpiredView />
      </Suspense>
    </AuthFrame>
  );
}
