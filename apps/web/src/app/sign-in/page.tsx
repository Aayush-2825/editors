import { Suspense } from "react";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth/auth-frame";
import { SignInForm } from "@/components/auth/sign-in-form";
import { formatSignInError, isLinkErrorCode } from "@/lib/auth-errors";
import { resolveHostContext } from "@/lib/tenant";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect?: string; email?: string; error?: string }>;
}) {
  const hdrs = await headers();
  const hostCtx = resolveHostContext(
    hdrs.get("x-forwarded-host") ?? hdrs.get("host"),
  );
  const params = await searchParams;

  if (params.error && isLinkErrorCode(params.error)) {
    const query = new URLSearchParams({ error: params.error });
    if (params.email) query.set("email", params.email);
    if (params.redirect) query.set("redirect", params.redirect);
    redirect(`/auth/link-expired?${query.toString()}`);
  }

  const initialError = formatSignInError(params.error);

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
          initialError={initialError}
        />
      </Suspense>
    </AuthFrame>
  );
}
