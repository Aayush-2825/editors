import { Suspense } from "react";
import Link from "next/link";
import { Spinner } from "@repo/ui";
import { AuthFrame } from "@/components/auth/auth-frame";
import { WorkspacePicker } from "@/components/auth/workspace-picker";

export default function WorkspacesPickerPage() {
  return (
    <AuthFrame
      title="Choose a workspace"
      subtitle="Select the studio you want to open."
      footer={
        <Link
          href="/accept-invite"
          className="text-foreground underline-offset-4 hover:underline"
        >
          Accept another invitation
        </Link>
      }
    >
      <Suspense
        fallback={
          <div className="flex items-center gap-3 py-4 text-sm text-muted-foreground">
            <Spinner />
            <span>Loading your workspaces...</span>
          </div>
        }
      >
        <WorkspacePicker />
      </Suspense>
    </AuthFrame>
  );
}
