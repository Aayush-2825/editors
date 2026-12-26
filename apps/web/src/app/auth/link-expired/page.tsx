import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { AuthCard } from "@/components/auth/auth-card";
import { authLink } from "@/components/auth/auth-parts";
import { LinkExpiredView } from "@/components/auth/link-expired-view";
import { Spinner } from "@/components/ui/spinner";

export const metadata: Metadata = { title: "Link expired" };

export default function LinkExpiredPage() {
  return (
    <AuthCard
      title="Link expired"
      subtitle="Request a fresh single-use link to continue."
      footer={
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          <Link href="/sign-in" className={authLink}>
            Back to sign in
          </Link>
          <Link href="/verify-email" className={authLink}>
            Verify email
          </Link>
        </div>
      }
    >
      <Suspense
        fallback={
          <div className="flex items-center gap-3 py-4 text-fg-secondary">
            <Spinner />
            <span>Loading recovery options...</span>
          </div>
        }
      >
        <LinkExpiredView />
      </Suspense>
    </AuthCard>
  );
}
