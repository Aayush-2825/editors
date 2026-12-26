import { Suspense } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthCard } from "@/components/auth/auth-card";
import { authLink } from "@/components/auth/auth-parts";
import { SignInForm } from "@/components/auth/sign-in-form";
import { formatSignInError, isLinkErrorCode } from "@/lib/auth-errors";
import { resolveHostContext } from "@/lib/tenant";

export const metadata: Metadata = { title: "Sign in" };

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
    <AuthCard
      title="Sign in"
      footer={
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          <Link href="/accept-invite" className={authLink}>
            Accept invitation
          </Link>
          <Link href="/verify-email" className={authLink}>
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
    </AuthCard>
  );
}
