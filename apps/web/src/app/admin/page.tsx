"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { PlatformConsole } from "@/components/platform/console";
import { flatButtonVariants } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";
import { errorCopy } from "@/lib/reason-copy";

const readMe = async () => ((await hasActiveSession()) ? api.getMe() : null);

/** The platform console. It asks who is signed in before it asks for anything else. */
export default function PlatformAdminPage() {
  const me = useQuery({ queryKey: ["platform", "me"], queryFn: readMe, retry: false });
  if (me.isPending) return <SkeletonRows />;
  if (me.error) return <ErrorState flat message={errorCopy(me.error)} onRetry={() => void me.refetch()} />;
  if (!me.data?.user.isPlatformAdmin) {
    return (
      <div className="flex max-w-lg flex-col items-start gap-3 py-6">
        <h1 className="text-h2 text-fg-strong">Platform admin access required</h1>
        <p className="text-body-sm text-fg-secondary">
          {me.data ? "Your account belongs to a studio workspace, not the platform console." : "Sign in with a platform admin account."}
        </p>
        <Link href={me.data ? "/" : "/sign-in?redirect=/admin"} className={flatButtonVariants({ variant: "primary" })}>
          {me.data ? "Go to your studios" : "Sign in"}
        </Link>
      </div>
    );
  }
  return <PlatformConsole />;
}
