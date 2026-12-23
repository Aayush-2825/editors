"use client";

import { ActionButton, EmptyState, ErrorState, LoadMore, Row, RowList, SkeletonRows } from "@/components/ui";
import { ArchiveIcon, FilmIcon } from "lucide-react";
import { api, type VideoAssetRow } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";
import { useVideoChange } from "./use-edited";

const videosOf = (page: { assets: VideoAssetRow[] }) => page.assets;

/** The videos that were put away, to look at one or to bring it back. They are not in Edited. */
export function ArchivedVideosPanel({ projectId }: { projectId: string }) {
  const { changeNow } = useVideoChange(projectId);
  const list = useCursorList({
    queryKey: ["edited", projectId, "archived"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) =>
      api.listProjectVideos(projectId, undefined, { archived: "true", cursor }, signal),
    itemsOf: videosOf,
  });
  if (list.error && !list.first) {
    return <ErrorState flat message={errorCopy(list.error, "Could not load videos.")} onRetry={() => void list.reload()} />;
  }
  if (list.loading) return <SkeletonRows />;
  if (list.items.length === 0) {
    return <EmptyState flat icon={<ArchiveIcon strokeWidth={ICON_STROKE} />} message="No archived videos." />;
  }
  return (
    <>
      <RowList aria-label="Archived videos">
        {list.items.map((video) => (
          <Row
            key={video.id}
            title={video.title}
            href={`/projects/${encodeURIComponent(projectId)}/videos/${encodeURIComponent(video.versions[0]?.id ?? "")}`}
            leading={<FilmIcon strokeWidth={ICON_STROKE} />}
            trailing={
              <ActionButton
                flat
                size="sm"
                variant="ghost"
                action="unarchive"
                perm={video._perm}
                aria-label={`Unarchive ${video.title}`}
                onPress={() => changeNow(() => api.unarchiveVideoAsset(video.id, video._perm!.rowVersion!), "Video unarchived.")}
              >
                Unarchive
              </ActionButton>
            }
          />
        ))}
      </RowList>
      {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
    </>
  );
}
