"use client";

/** `/projects/:projectId/scripts`: the project's scripts, from `GET /scripts?projectId=`. */
import * as React from "react";
import { PlusIcon } from "lucide-react";
import { MAX_PAGE_SIZE } from "@repo/shared";
import { useWorkspaceSession } from "@/components/providers";
import { NewScriptDialog, SCRIPT_STATUS_LABEL } from "@/components/scripts/script-dialogs";
import { Button, EmptyState, ErrorState, LoadMore, Row, RowList, SkeletonRows } from "@/components/ui";
import { api } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";
import type { ScriptRow } from "@/lib/script-wire";
import { useCursorList } from "@/lib/use-cursor-list";
import { ProjectFrame } from "./project-frame";
import { CodecArt } from "@/components/icons/codec-art";
import { CodecIcon } from "@/components/icons/codec-icons";

export function ProjectScripts({ projectId }: { projectId: string }) {
  const [creating, setCreating] = React.useState(false);
  // What may be done with scripts is the answer's to say, and the list reads it.
  const [write, setWrite] = React.useState({ may: false, locked: false });
  const isOwner = useWorkspaceSession()?.currentWorkspace?._perm?.actions.includes("view_billing") ?? false;
  return (
    <ProjectFrame
      projectId={projectId}
      view="scripts"
      primary={({ limited }) =>
        write.may && !limited ? (
          <Button flat variant="primary" onClick={() => setCreating(true)} disabledReason={write.locked ? readOnlyReason(isOwner) : undefined}>
            <PlusIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4" />
            New script
          </Button>
        ) : null
      }
    >
      {() => (
        <>
          <ScriptRows projectId={projectId} onWrite={setWrite} />
          {creating ? <NewScriptDialog initialProjectId={projectId} onClose={() => setCreating(false)} /> : null}
        </>
      )}
    </ProjectFrame>
  );
}

function ScriptRows({ projectId, onWrite }: { projectId: string; onWrite: (write: { may: boolean; locked: boolean }) => void }) {
  const list = useCursorList({
    queryKey: ["scripts", "of-project", projectId],
    fetchPage: async (cursor: string | undefined, signal: AbortSignal) => {
      const page = await api.listScripts(undefined, { projectId, cursor, limit: MAX_PAGE_SIZE / 2 }, signal);
      return { ...page, nextCursor: page.nextCursor ?? null };
    },
    itemsOf: (page: { scripts: ScriptRow[] }) => page.scripts,
    isReadOnReturn: true,
  });
  // As the Scripts page: `create_script` is never listed, `write_script` goes with it.
  const may = offers(list.first?._perm, "write_script");
  const isLocked = locked(list.first?._perm, "write_script");
  React.useEffect(() => onWrite({ may, locked: isLocked }), [may, isLocked, onWrite]);

  if (list.error && !list.first) return <ErrorState flat message={errorCopy(list.error, "Could not load the scripts.")} onRetry={() => void list.reload()} />;
  if (list.loading) return <SkeletonRows />;
  if (list.items.length === 0) return <EmptyState flat icon={<CodecArt name="empty-scripts" />} message="No scripts yet." />;
  return (
    <>
      <RowList aria-label="Scripts">
        {list.items.map((script) => (
          <Row
            key={script.id}
            title={script.title}
            href={`/scripts/${encodeURIComponent(script.id)}`}
            leading={<CodecIcon name="script" />}
            meta={SCRIPT_STATUS_LABEL[script.productionStatus]}
          />
        ))}
      </RowList>
      {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
    </>
  );
}
