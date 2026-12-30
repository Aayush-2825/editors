"use client";

/** The newest or a chosen version: its switches, its review, its comments and its PDF. */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { DecideActions } from "@/components/review/decide-actions";
import { AskClient, OpenRequestActions, RequestReview } from "@/components/review/request-review";
import { RequestStrip } from "@/components/review/request-strip";
import { ActionButton } from "@/components/ui/action-button";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StatusLabel } from "@/components/ui/status-label";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { REVIEW_STATUS } from "@/lib/review-status";
import { boardApi } from "@/lib/storyboard-api";
import type { BoardVersionRow } from "@/lib/storyboard-wire";
import { BoardNotes } from "./board-notes";
import { PdfExport } from "./board-export";
import type { Kept } from "@/lib/use-kept";
import { CodecIcon } from "@/components/icons/codec-icons";

export function BoardReview({ version, isArchived, refresh, kept }: { version: BoardVersionRow; isArchived: boolean; refresh: () => Promise<unknown>; kept?: Kept }) {
  const { push } = useToast();
  const read = useQuery({ queryKey: ["storyboard", version.storyboardId, "version", version.id], queryFn: () => boardApi.getVersion(version.id) });
  if (read.error) return <ErrorState flat message={errorCopy(read.error, "Could not load this version.")} onRetry={() => void read.refetch()} />;
  if (!read.data) return <SkeletonRows />;
  const detail = read.data.version;
  const perm = { ...detail._perm, rowVersion: detail.rowVersion };
  const reviewed = { ...detail, _perm: perm };
  const request = detail.openRequest;
  const frameName = (frameId: string) => {
    const at = read.data.frames.findIndex((frame) => frame.id === frameId);
    return at < 0 ? undefined : `Shot ${read.data.frames[at]!.shotNumber || at + 1}`;
  };
  const available = !request && !isArchived;

  const change = async (work: () => Promise<unknown>, said: string) => {
    try {
      await work();
      push({ message: said, tone: "success" });
    } catch (error) {
      push({ message: errorCopy(error, "It could not be changed."), tone: "urgent" });
    }
    await refresh();
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-body-sm text-fg-primary">{`v${detail.versionNumber} · ${detail.label}`}</p>
        <StatusLabel status={REVIEW_STATUS[detail.reviewStatus].tone} label={REVIEW_STATUS[detail.reviewStatus].label} />
      </div>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        <ActionButton
          flat
          size="sm"
          action="set_client_visible"
          perm={perm}
          onPress={() =>
            change(
              () => boardApi.setVisibility(detail.id, !detail.isClientVisible, detail.rowVersion),
              detail.isClientVisible ? "The client can no longer see this version." : "The client can see this version.",
            )
          }
        >
          <CodecIcon name={detail.isClientVisible ? "client-visible" : "team-only"} className="size-4.5" />
          {detail.isClientVisible ? "Client can see" : "Internal only"}
        </ActionButton>
        <ActionButton
          flat
          size="sm"
          action="set_download_access"
          perm={perm}
          onPress={() =>
            change(
              () => boardApi.setDownload(detail.id, !detail.clientDownloadEnabled, detail.rowVersion),
              detail.clientDownloadEnabled ? "The client can no longer download it." : "The client can download it.",
            )
          }
        >
          {detail.clientDownloadEnabled ? "Client can download" : "No client download"}
        </ActionButton>
        {request ? (
          <DecideActions
            versionNumber={detail.versionNumber}
            perm={perm}
            expectedRowVersion={request.rowVersion}
            send={(input, key) => api.decideReviewRequest(request.id, input, key)}
            refresh={refresh}
          />
        ) : null}
        <RequestReview version={reviewed} of="storyboard-versions" available={available} hasPrimary refresh={refresh} />
        {available ? <AskClient version={reviewed} isVisible={detail.isClientVisible} of="storyboard-versions" hasPrimary refresh={refresh} /> : null}
      </div>
      {request ? (
        <RequestStrip request={request} staff={request}>
          <OpenRequestActions request={request} of="storyboard-versions" refresh={refresh} />
        </RequestStrip>
      ) : null}
      {detail.decisions.length > 0 ? (
        <ul aria-label="Decisions" className="flex flex-col divide-y divide-subtle">
          {detail.decisions.map((decision, at) => (
            <li key={`${decision.requestId}:${decision.createdAt}:${at}`} className="py-2 text-body-sm">
              <p className="text-fg-primary">{`${decision.by.name} ${decision.decision === "approve" ? "approved" : "asked for changes"}`}</p>
              {decision.reason ? <p className="whitespace-pre-wrap text-fg-secondary">{decision.reason}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <PdfExport request={(layout) => boardApi.requestExport(version.storyboardId, { versionId: detail.id, layout })} read={boardApi.getExport} />
      <section aria-label="Version comments" className="flex flex-col gap-2">
        <h3 className="text-section text-fg-strong">Comments</h3>
        <BoardNotes
          storyboardId={version.storyboardId}
          versionId={detail.id}
          frameId={null}
          frameName={frameName}
          kept={kept}
          mayWrite={["comment", "comment_internal", "comment_client"].some((action) => detail._perm.actions.includes(action))}
          mayChoose={detail._perm.actions.includes("comment_client")}
        />
      </section>
    </div>
  );
}
