"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { flatButtonVariants } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { ApiClientError } from "@/lib/api-client";
import { canvasApi } from "@/lib/canvas-api";
import { versionPlaylist } from "@/lib/playback";
import { useCopy } from "@/lib/use-copy";
import { OutsideCanvasView } from "./outside-canvas";
import { PublicationNotes } from "./publication-notes";

const usePublication = (projectId: string) =>
  useQuery({ queryKey: ["portal", "canvas", projectId], queryFn: () => canvasApi.portal(projectId), staleTime: 0, retry: false });

/** On a project of the portal: a way to its canvas, once something of it is published. */
export function PortalCanvasLink({ projectId }: { projectId: string }) {
  if (!usePublication(projectId).data) return null;
  return (
    <Link href={`/portal/projects/${encodeURIComponent(projectId)}/canvas`} className={flatButtonVariants({ variant: "secondary", className: "min-h-11 self-start" })}>
      Canvas
    </Link>
  );
}

export function PortalCanvas({ projectId }: { projectId: string }) {
  const read = usePublication(projectId);
  const { errorCopy } = useCopy();
  // By its token, which stays with the card when its number moves.
  const [chosen, setChosen] = React.useState<string | null>(null);

  // Nothing published, withdrawn, or not theirs: one answer, whichever it is.
  if (read.error instanceof ApiClientError && [403, 404].includes(read.error.status)) return <p className="py-6 text-body text-fg-secondary">Not available</p>;
  if (read.error) return <ErrorState flat message={errorCopy(read.error, "The canvas could not be loaded.")} onRetry={() => void read.refetch()} />;
  if (!read.data) return <SkeletonRows />;
  const { id, publishedAt, _perm } = read.data;
  const found = read.data.items.find((item) => item.cardToken === chosen);
  const card = found ? { ordinal: found.ordinal, cardToken: found.cardToken } : null;
  const choose = (ordinal: number) => setChosen(read.data.items.find((item) => item.ordinal === ordinal)?.cardToken ?? null);

  return (
    <div className="flex flex-col gap-4 py-4">
      <header>
        <h1 className="text-h2 text-fg-strong">Canvas</h1>
        {publishedAt ? <p className="text-body-sm text-fg-muted">{`Published ${new Date(publishedAt).toLocaleDateString([], { dateStyle: "medium" })}`}</p> : null}
      </header>
      <OutsideCanvasView canvas={read.data} playUrl={versionPlaylist} onOpen={choose} />
      {chosen !== null ? (
        <button type="button" className={flatButtonVariants({ variant: "ghost", size: "sm", className: "min-h-11 self-start" })} onClick={() => setChosen(null)}>
          Comment on the whole canvas instead
        </button>
      ) : null}
      <PublicationNotes
        publicationId={id}
        card={card}
        cardGone={chosen !== null && !card}
        onStale={() => read.refetch()}
        mayWrite={_perm.actions.includes("comment")}
      />
    </div>
  );
}
