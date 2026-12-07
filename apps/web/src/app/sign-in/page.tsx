import { Suspense } from "react";
import { headers } from "next/headers";
import Link from "next/link";
import { AuthFrame } from "@/components/auth/auth-frame";
import { SignInForm } from "@/components/auth/sign-in-form";
import { resolveHostContext } from "@/lib/tenant";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect?: string; email?: string }>;
}) {
  const hdrs = await headers();
  const hostCtx = resolveHostContext(
    hdrs.get("x-forwarded-host") ?? hdrs.get("host"),
  );
  const params = await searchParams;

  return (
    <AuthFrame
      title="Sign in"
      workspaceSlug={hostCtx.slug}
      footer={
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Link
            href="/accept-invite"
            className="text-foreground underline-offset-4 hover:underline"
          >
            Accept invitation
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
      <Suspense fallback={null}>
        <SignInForm
          workspaceSlug={hostCtx.slug}
          redirectTo={params.redirect ?? null}
          defaultEmail={params.email ?? ""}
        />
      </Suspense>
    </AuthFrame>
  );
}
