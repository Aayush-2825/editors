"use client";

import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { useWorkspaceSession } from "@/components/providers";
import { resolveHostContext } from "@/lib/tenant";
import { SettingsPanes } from "./settings-panes";

export function SettingsIndex() {
  const workspace = useWorkspaceSession()?.currentWorkspace;
  const mode = typeof window === "undefined" ? "tenant" : resolveHostContext(window.location.host).mode;
  return (
    <AppStudioFrame
      density="comfortable"
      mode={mode}
      workspaceName={workspace?.workspace.name ?? "Codec Studio"}
      breadcrumbs={[{ label: "Settings" }]}
    >
      <SettingsPanes current={null}>
        <p className="text-body-sm text-fg-muted max-md:hidden">Choose a section.</p>
      </SettingsPanes>
    </AppStudioFrame>
  );
}
