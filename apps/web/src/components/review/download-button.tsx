"use client";

import { ActionButton } from "@/components/ui/action-button";
import { useToast } from "@/components/ui/toast";
import type { Perm } from "@/lib/api-client";
import { useCopy } from "@/lib/use-copy";
import { CodecIcon } from "@/components/icons/codec-icons";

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
      <CodecIcon name="download" className="size-4.5" />
      Download
    </ActionButton>
  );
}
