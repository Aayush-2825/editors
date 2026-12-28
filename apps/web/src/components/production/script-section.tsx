"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { parseAsString, useQueryState } from "nuqs";
import { FileTextIcon } from "lucide-react";
import { NameDialog } from "@/components/hierarchy/name-dialog";
import { useWorkspaceSession } from "@/components/providers";
import { LIVE_STATUS_LABEL, useAutoSnapshot } from "@/components/scripts/live-script";
import { ScriptBody } from "@/components/scripts/script-body";
import type { LiveStatus } from "@/components/scripts/script-blocknote-editor";
import {
  Button,
  EmptyState,
  ErrorState,
  InlineSelect,
  InlineText,
  Section,
  SkeletonRows,
  StatusLabel,
  useToast,
  type StatusName,
} from "@/components/ui";
import { api } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { locked, offers } from "@/lib/perm";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { useNear } from "@/lib/use-near";
import { SCRIPT_SECTION_ID, useScriptBridge } from "./script-bridge";

const APPROVAL: Record<"draft" | "in_review" | "approved", { label: string; status: StatusName }> = {
  draft: { label: "Draft", status: "neutral" },
  in_review: { label: "In review", status: "attention" },
  approved: { label: "Approved", status: "success" },
};

/**
 * Section 3 of a project: its script, with the editor and the live sync of its own page.
 * The editor is not loaded before one scrolls near. Comments, versions and review stay on
 * the page of the script.
 */
export function ScriptSection({ projectId }: { projectId: string }) {
  const isOwner = useWorkspaceSession()?.currentWorkspace?._perm?.actions.includes("view_billing") ?? false;
  const [place, near] = useNear<HTMLDivElement>();
  const { push } = useToast();
  const client = useQueryClient();
  const [asked, setAsked] = useQueryState("script", parseAsString);
  const [creating, setCreating] = React.useState(false);
  const list = useQuery({
    queryKey: ["scripts", { projectId }],
    queryFn: ({ signal }) => api.listScripts(undefined, { projectId, archived: "false" }, signal),
    enabled: near,
  });
  const scripts = list.data?.scripts ?? [];
  // The one that was changed last, unless another is asked for.
  const script = scripts.find(({ id }) => id === asked) ?? scripts[0];
  const perm = list.data?._perm;
  const canWrite = offers(perm, "write_script");
  const readOnly = locked(perm, "write_script") ? readOnlyReason(isOwner) : undefined;

  return (
    <div id={SCRIPT_SECTION_ID}>
    <Section
      title="Script"
      divided
      action={
        script
          ? { label: "Open script page", href: `/scripts/${encodeURIComponent(script.id)}` }
          : undefined
      }
    >
      <div ref={place} className="flex min-h-24 flex-col gap-3">
        {list.error ? (
          <ErrorState flat message={errorCopy(list.error, "Could not load the script.")} onRetry={() => void list.refetch()} />
        ) : !list.data ? (
          <SkeletonRows />
        ) : !script ? (
          <EmptyState
            flat
            icon={<FileTextIcon strokeWidth={ICON_STROKE} />}
            message="No script yet."
            action={
              canWrite ? (
                <Button flat onClick={() => setCreating(true)} disabledReason={readOnly}>
                  New script
                </Button>
              ) : undefined
            }
          />
        ) : (
          <InlineScript
            key={script.id}
            scriptId={script.id}
            picker={
              scripts.length > 1 ? (
                <InlineSelect
                  label="Script"
                  value={script.id}
                  options={scripts.map(({ id, title }) => ({ value: id, label: title }))}
                  onChange={(id) => void setAsked(id)}
                />
              ) : null
            }
          />
        )}
      </div>
      {creating ? (
        <NameDialog
          title="New script"
          label="Title"
          submitLabel="Create script"
          maxLength={160}
          onClose={() => setCreating(false)}
          onSubmit={async (title) => {
            await api.createScript({ title, projectId, visibility: "project" });
            push({ message: "Script created.", tone: "success" });
            await client.invalidateQueries({ queryKey: ["scripts"] });
          }}
        />
      ) : null}
    </Section>
    </div>
  );
}

function InlineScript({ scriptId, picker }: { scriptId: string; picker: React.ReactNode }) {
  const { push } = useToast();
  const client = useQueryClient();
  const session = useWorkspaceSession();
  const [live, setLive] = React.useState<LiveStatus>("opening");
  const detail = useQuery({ queryKey: ["scripts", scriptId], queryFn: () => api.getScript(scriptId) });
  const editable = detail.data?.script._perm?.actions.includes("update") ?? false;
  const { register } = useScriptBridge();
  const stop = React.useRef<(() => void) | null>(null);
  const ready = React.useCallback(
    (editor: { add: Parameters<typeof register>[0] } | null) => {
      stop.current?.();
      stop.current = editor ? register(editor.add) : null;
    },
    [register],
  );
  useAutoSnapshot(scriptId, editable && live === "live");
  // A script this person may only read says so, and keeps nothing to put into the next one.
  const readOnly = detail.data !== undefined && !editable;
  React.useEffect(() => {
    if (readOnly) return register(() => push({ message: "You cannot add to this script.", tone: "urgent" }));
  }, [readOnly, register, push]);

  if (detail.error) {
    return <ErrorState flat message={errorCopy(detail.error, "Could not load the script.")} onRetry={() => void detail.refetch()} />;
  }
  if (!detail.data) return <SkeletonRows />;
  const { script } = detail.data;

  const rename = async (title: string) => {
    try {
      await api.updateScript(scriptId, { title, expectedRowVersion: script.rowVersion });
      await client.invalidateQueries({ queryKey: ["scripts"] });
    } catch (error) {
      push({ message: errorCopy(error, "Could not rename the script."), tone: "urgent" });
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {picker}
        {editable ? (
          <InlineText label="Script title" value={script.title} maxLength={160} onCommit={rename} className="max-w-sm" />
        ) : picker ? null : (
          <p className="text-body-sm text-fg-primary">{script.title}</p>
        )}
        <StatusLabel {...APPROVAL[script.approvalStatus]} />
        <p className="text-body-sm text-fg-secondary">
          <span className="sr-only">Connection: </span>
          {LIVE_STATUS_LABEL[live]}
        </p>
      </div>
      <ScriptBody
        scriptId={scriptId}
        title={script.title}
        projectId={script.projectId}
        editable={editable}
        targetSeconds={script.targetDurationSeconds}
        userName={session?.currentWorkspace?.actor.name ?? "Studio Member"}
        onStatusChange={setLive}
        onReady={editable ? ready : undefined}
      />
    </>
  );
}
