"use client";

import { DownloadIcon } from "lucide-react";
import { ActionButton } from "@/components/ui/action-button";
import { useToast } from "@/components/ui/toast";
import type { Perm } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { useCopy } from "@/lib/use-copy";

export interface DownloadButtonProps {
  /** The version's `_perm`, which decides whether it is there. */
  perm: Perm | undefined;
  /** Asked for on the press: the address is short-lived. */
  downloadUrl: () => Promise<{ downloadUrl: string }>;
  /** Names the file where there are several of these. */
  label?: string;
}

export function DownloadButton({ perm, downloadUrl, label }: DownloadButtonProps) {
  const { push } = useToast();
  const { errorCopy } = useCopy();
  return (
    <ActionButton
      flat
      action="download"
      perm={perm}
      size="sm"
      aria-label={label}
      onPress={async () => {
        try {
          const { downloadUrl: url } = await downloadUrl();
          window.open(url, "_blank", "noopener,noreferrer");
        } catch (error) {
          push({ message: errorCopy(error, "Could not start download."), tone: "urgent" });
        }
      }}
    >
      <DownloadIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-3.5" />
      Download
    </ActionButton>
  );
}
