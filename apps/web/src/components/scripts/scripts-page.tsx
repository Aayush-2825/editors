"use client";

/** Every script the person may open: as a list, and as the board of ideas (§12.2 N5). */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseAsBoolean, parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { FileTextIcon } from "lucide-react";
import { SCRIPT_PRODUCTION_STATUSES, type ScriptProductionStatus } from "@repo/shared";
import { useWorkspaceSession } from "@/components/providers";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { InlineSelect } from "@/components/ui/inline-select";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Row, RowList } from "@/components/ui/row-list";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SkeletonRows } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { SCRIPT_TEMPLATES } from "@/lib/script-templates";
import type { ScriptRow } from "@/lib/script-wire";
import { fetchAll, fetchAllProjects, PROJECTS_CUT, useCursorList } from "@/lib/use-cursor-list";
import { SCRIPT_STATUS_LABEL } from "./script-dialogs";

const VIEWS = [
  { value: "list", label: "List" },
  { value: "ideas", label: "Ideas" },
] as const;
const SELECT = "min-h-control-flat w-full rounded-control border border-control bg-inset px-2 text-base sm:text-body-sm pointer-coarse:min-h-11";
const DRAGGED = "application/x-codec-script-card";

const hrefOf = (script: ScriptRow) => `/scripts/${encodeURIComponent(script.id)}`;
type ScriptsPageRead = Awaited<ReturnType<typeof api.listScripts>> & { nextCursor: string | null };
const scriptsOf = (page: ScriptsPageRead) => page.scripts;
/** A list that is not paged says no cursor at all. */
const pageOfScripts = async (query: Parameters<typeof api.listScripts>[1], signal?: AbortSignal): Promise<ScriptsPageRead> => {
  const page = await api.listScripts(undefined, query, signal);
  return { ...page, nextCursor: page.nextCursor ?? null };
};

export function ScriptsPage() {
  const session = useWorkspaceSession();
  const workspace = session?.currentWorkspace;
  const isOwner = workspace?._perm?.actions.includes("view_billing") ?? false;
  const [{ view, search, archived }, setUrl] = useQueryStates({
    view: parseAsStringLiteral(["list", "ideas"] as const).withDefault("list"),
    search: parseAsString.withDefault(""),
    archived: parseAsBoolean.withDefault(false),
  });
  const [creating, setCreating] = React.useState(false);
  const words = React.useDeferredValue(search.trim());
  const filter = { ...(words ? { search: words } : {}), ...(archived ? { archived: "true" as const } : {}) };
  const list = useCursorList({
    queryKey: ["scripts", "list", filter],
    fetchPage: (cursor, signal) => pageOfScripts({ ...filter, cursor, limit: 50 }, signal),
    itemsOf: scriptsOf,
    isReadOnReturn: true,
  });
  const perm = list.first?._perm;
  const canWrite = offers(perm, "write_script");
  const readOnly = locked(perm, "write_script") ? readOnlyReason(isOwner) : undefined;

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={workspace?.workspace.name ?? "Codec Studio"}
      workspaceStatus={workspace?.workspace.status}
      breadcrumbs={[{ label: "Scripts" }]}
      pageTitle="Scripts"
      user={workspace?.actor ? { name: workspace.actor.name, email: workspace.actor.email, role: workspace.actor.role ?? undefined } : undefined}
    >
      <div className="flex flex-col gap-4">
        <PageHeader
          flat
          title="Scripts"
          primaryAction={canWrite ? { label: "New script", onClick: () => setCreating(true), disabledReason: readOnly } : undefined}
        />
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl aria-label="View" options={VIEWS} value={view} onChange={(next) => void setUrl({ view: next })} />
          {view === "list" ? (
            <>
              <Input
                flat
                type="search"
                aria-label="Search scripts"
                placeholder="Search"
                maxLength={120}
                value={search}
                onChange={(event) => void setUrl({ search: event.target.value || null })}
                className="max-w-64"
              />
              <Button flat size="sm" variant="ghost" aria-pressed={archived} onClick={() => void setUrl({ archived: archived ? null : true })}>
                Archived
              </Button>
            </>
          ) : null}
        </div>
        {view === "ideas" ? (
          <Board />
        ) : list.error ? (
          <ErrorState flat message={errorCopy(list.error, "Could not load the scripts.")} onRetry={() => void list.reload()} />
        ) : list.loading ? (
          <SkeletonRows />
        ) : list.items.length === 0 ? (
          <EmptyState
            flat
            icon={<FileTextIcon strokeWidth={ICON_STROKE} />}
            message={words ? "No script matches." : archived ? "No archived scripts." : "No scripts yet."}
          />
        ) : (
          <>
            <RowList aria-label="Scripts">
              {list.items.map((script) => (
                <Row
                  key={script.id}
                  title={script.title}
                  href={hrefOf(script)}
                  meta={[SCRIPT_STATUS_LABEL[script.productionStatus], script.targetPlatform, new Date(script.updatedAt).toLocaleDateString()]
                    .filter(Boolean)
                    .join(" · ")}
                />
              ))}
            </RowList>
            {list.hasMore ? (
              <Button flat variant="ghost" loading={list.loadingMore} onClick={list.loadMore} className="self-start">
                Load more
              </Button>
            ) : null}
          </>
        )}
      </div>
      {creating ? <NewScriptDialog onClose={() => setCreating(false)} /> : null}
    </AppStudioFrame>
  );
}

/** A column for each step. Order within one is the order of the last change: the server keeps none. */
function Board() {
  const { push } = useToast();
  const client = useQueryClient();
  const board = useQuery({
    queryKey: ["scripts", "board"],
    queryFn: () =>
      fetchAll(
        ({ cursor, limit }) => pageOfScripts({ cursor, limit }),
        scriptsOf,
      ),
    staleTime: 0,
  });
  const [over, setOver] = React.useState<ScriptProductionStatus | null>(null);

  if (board.error) return <ErrorState flat message={errorCopy(board.error, "Could not load the scripts.")} onRetry={() => void board.refetch()} />;
  if (!board.data) return <SkeletonRows />;
  const scripts = board.data.items;
  const mayMove = (script: ScriptRow) => script._perm?.actions.includes("update") ?? false;

  const move = async (script: ScriptRow, productionStatus: ScriptProductionStatus) => {
    if (script.productionStatus === productionStatus || !mayMove(script)) return;
    try {
      await api.updateScript(script.id, { productionStatus, expectedRowVersion: script.rowVersion });
      push({ message: `Moved ${script.title} to ${SCRIPT_STATUS_LABEL[productionStatus]}.`, tone: "success" });
    } catch (error) {
      push({ message: errorCopy(error, "It could not be moved."), tone: "urgent" });
    }
    await client.invalidateQueries({ queryKey: ["scripts"] });
  };

  return (
    <>
      {board.data.truncated ? <p className="text-body-sm text-fg-muted">Only the newest scripts are on the board.</p> : null}
      <div className="flex gap-4 overflow-x-auto pb-2">
        {SCRIPT_PRODUCTION_STATUSES.map((status) => {
          const cards = scripts.filter((script) => script.productionStatus === status);
          // Approved is what a review says, so nothing is dropped there.
          const takes = status !== "approved";
          return (
            <section
              key={status}
              aria-label={SCRIPT_STATUS_LABEL[status]}
              className={`flex w-64 shrink-0 flex-col gap-2 border-t pt-2 ${over === status ? "border-fg-strong" : "border-subtle"}`}
              onDragOver={(event) => {
                if (!takes || !event.dataTransfer.types.includes(DRAGGED)) return;
                event.preventDefault();
                setOver(status);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(event) => {
                setOver(null);
                const script = scripts.find(({ id }) => id === event.dataTransfer.getData(DRAGGED));
                if (!takes || !script) return;
                event.preventDefault();
                void move(script, status);
              }}
            >
              <h2 className="text-section text-fg-strong">
                {SCRIPT_STATUS_LABEL[status]} <span className="text-body-sm text-fg-muted">{cards.length}</span>
              </h2>
              <ul className="flex flex-col divide-y divide-subtle">
                {cards.map((script) => (
                  <li
                    key={script.id}
                    className="flex flex-col items-start gap-1 py-2"
                    draggable={mayMove(script)}
                    onDragStart={(event) => event.dataTransfer.setData(DRAGGED, script.id)}
                  >
                    <Link href={hrefOf(script)} className="flex min-h-11 items-center text-body-sm text-fg-primary hover:underline">
                      {script.title}
                    </Link>
                    {script.hook ? <p className="text-caption text-fg-muted">{script.hook}</p> : null}
                    {mayMove(script) ? (
                      <InlineSelect
                        label={`Move ${script.title} to`}
                        value={script.productionStatus}
                        options={SCRIPT_PRODUCTION_STATUSES.map((value) => ({
                          value,
                          label: SCRIPT_STATUS_LABEL[value],
                          ...(value === "approved" && status !== "approved" ? { blocked: "set by review" } : {}),
                        }))}
                        onChange={(next) => void move(script, next)}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
              {status === "approved" ? <p className="text-caption text-fg-muted">A script arrives here when its review is approved.</p> : null}
            </section>
          );
        })}
      </div>
    </>
  );
}

function NewScriptDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [title, setTitle] = React.useState("");
  const [projectId, setProjectId] = React.useState("");
  const [template, setTemplate] = React.useState("");
  const projects = useQuery({ queryKey: ["projects", "all"], queryFn: () => fetchAllProjects() });

  return (
    <FormDialog
      title="New script"
      submitLabel="Create script"
      ready={title.trim().length > 0}
      failure="The script could not be created."
      onClose={onClose}
      onSubmit={async () => {
        const { script } = await api.createScript({ title: title.trim(), ...(projectId ? { projectId, visibility: "project" } : {}) });
        router.push(`/scripts/${encodeURIComponent(script.id)}${template ? `?template=${template}` : ""}`);
      }}
    >
      <Field label="Title">{(id) => <Input flat id={id} maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} />}</Field>
      <Field label="Start from">
        {(id) => (
          <select id={id} className={SELECT} value={template} onChange={(event) => setTemplate(event.target.value)}>
            <option value="">A blank page</option>
            {SCRIPT_TEMPLATES.map((row) => (
              <option key={row.id} value={row.id}>
                {row.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Project (optional)">
        {(id) => (
          <select id={id} className={SELECT} value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            <option value="">No project</option>
            {projects.data?.items.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      {projects.data?.truncated ? <p className="text-caption text-fg-muted">{PROJECTS_CUT}</p> : null}
    </FormDialog>
  );
}
