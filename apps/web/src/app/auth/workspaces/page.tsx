import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { AuthCard } from "@/components/auth/auth-card";
import { authLink } from "@/components/auth/auth-parts";
import { WorkspacePicker } from "@/components/auth/workspace-picker";
import { Spinner } from "@/components/ui/spinner";

export const metadata: Metadata = { title: "Choose a workspace" };

export default function WorkspacesPickerPage() {
  return (
    <AuthCard
      title="Choose a workspace"
      subtitle="Select the studio you want to open."
      footer={
        <Link href="/accept-invite" className={authLink}>
          Accept another invitation
        </Link>
      }
    >
      <Suspense
        fallback={
          <div className="flex items-center gap-3 py-4 text-body-sm text-fg-secondary">
            <Spinner />
            <span>Loading your workspaces...</span>
          </div>
        }
      >
        <WorkspacePicker />
      </Suspense>
    </AuthCard>
  );
}
