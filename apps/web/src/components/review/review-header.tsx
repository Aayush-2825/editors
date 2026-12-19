import type * as React from "react";
import { DownloadIcon } from "lucide-react";
import { toast } from "@repo/ui";
import { ActionButton } from "@/components/ui/action-button";
import { VersionStack, type VersionStackProps } from "@/components/ui/version-stack";
import type { Perm } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

export interface ReviewHeaderProps {
  title: string;
  versions: VersionStackProps["versions"];
  currentId: string;
  onSelectVersion: (versionId: string) => void;
  /** The version's `_perm`, which decides the download. */
  perm: Perm | undefined;
  downloadUrl: () => Promise<{ downloadUrl: string }>;
  /** Further controls, before the download. */
  children?: React.ReactNode;
}

export function ReviewHeader({
  title,
  versions,
  currentId,
  onSelectVersion,
  perm,
  downloadUrl,
  children,
}: ReviewHeaderProps) {
  return (
    <div className="flex min-h-(--review-action-h) flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-h1 tracking-heading text-fg-strong">{title}</h1>
        <VersionStack versions={versions} currentId={currentId} onSelect={onSelectVersion} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <ActionButton
          action="download"
          perm={perm}
          variant="secondary"
          size="sm"
          onPress={async () => {
            try {
              const { downloadUrl: url } = await downloadUrl();
              window.open(url, "_blank", "noopener,noreferrer");
            } catch (error) {
              toast.error(errorCopy(error));
            }
          }}
        >
          <DownloadIcon aria-hidden="true" className="size-3.5" />
          Download
        </ActionButton>
      </div>
    </div>
  );
}
