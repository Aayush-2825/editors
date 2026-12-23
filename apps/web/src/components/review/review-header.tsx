"use client";

import type * as React from "react";
import Link from "next/link";
import { ArrowLeftIcon, DownloadIcon } from "lucide-react";
import { ActionButton } from "@/components/ui/action-button";
import { useToast } from "@/components/ui/toast";
import type { Perm } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy } from "@/lib/reason-copy";

export interface ReviewHeaderProps {
  title: string;
  /** Where the video was opened from. A guest came from nowhere. */
  back?: { href: string; label: string };
  /** The version's `_perm`, which decides the download. */
  perm: Perm | undefined;
  downloadUrl: () => Promise<{ downloadUrl: string }>;
  /** Further controls, before the download. The primary action is in the bar under the player. */
  children?: React.ReactNode;
}

export function ReviewHeader({ title, back, perm, downloadUrl, children }: ReviewHeaderProps) {
  const { push } = useToast();
  return (
    <div className="flex min-h-(--review-header-h) flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div className="flex min-w-0 items-center gap-2">
        {back ? (
          <Link
            href={back.href}
            aria-label={back.label}
            className="-ml-2 inline-flex size-control-flat shrink-0 items-center justify-center rounded-control text-fg-secondary hover:bg-raised hover:text-fg-strong pointer-coarse:size-11"
          >
            <ArrowLeftIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4" />
          </Link>
        ) : null}
        <h1 className="truncate text-h3 text-fg-strong">{title}</h1>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <ActionButton
          flat
          action="download"
          perm={perm}
          size="sm"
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
      </div>
    </div>
  );
}
