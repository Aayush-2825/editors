"use client";

/** The versions of a script: the last five, then all; to read, to compare and to restore. */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import type { ScriptBlockChange } from "@repo/shared";
import { ScriptBlocks } from "@/components/review/script-document";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/error-state";
import { InlineSelect } from "@/components/ui/inline-select";
import { SkeletonRows } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import type { ScriptVersionRow } from "@/lib/script-wire";
import { ReferencesProvider } from "./references";
import { cardOf } from "./script-views";

const SHOWN = 5;

const nameOf = (version: ScriptVersionRow) => `v${version.versionNumber} · ${version.label}`;

export function VersionList({
  scriptId,
  versions,
  editable,
  onView,
  refresh,
}: {
  scriptId: string;
  /** Newest first. */
  versions: readonly ScriptVersionRow[];
  editable: boolean;
  onView: (versionId: string) => void;
  refresh: () => Promise<unknown>;
}) {
  const { push } = useToast();
  const [all, setAll] = React.useState(false);
  const [from, setFrom] = React.useState<string | null>(null);
  const [to, setTo] = React.useState<string | null>(null);
  const [comparing, setComparing] = React.useState<{ before: string; after: string } | null>(null);

  if (versions.length === 0) {
    return <p className="text-body-sm text-fg-muted">No versions yet. Publish one, or wait for the automatic copy.</p>;
  }
  const options = versions.map((version) => ({ value: version.id, label: nameOf(version) }));
  const before = from ?? versions[1]?.id ?? null;
  const after = to ?? versions[0]!.id;

  const restore = async (version: ScriptVersionRow) => {
    try {
      await api.restoreScriptVersion(scriptId, version.id);
      push({ message: `The draft is v${version.versionNumber} again.`, tone: "success" });
      await refresh();
    } catch (error) {
      push({ message: errorCopy(error, "The version could not be restored."), tone: "urgent" });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y divide-subtle">
        {(all ? versions : versions.slice(0, SHOWN)).map((version) => (
          <li key={version.id} className="flex flex-col gap-1 py-2">
            <p className="truncate text-body-sm text-fg-primary">{nameOf(version)}</p>
            <p className="text-caption text-fg-muted">
              {[version.isPublished ? "Published" : "Saved copy", version.createdByName, new Date(version.createdAt).toLocaleString()]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <div className="flex flex-wrap gap-1">
              <Button flat size="sm" variant="ghost" onClick={() => onView(version.id)}>
                View
              </Button>
              {editable ? (
                <ConfirmButton
                  flat
                  size="sm"
                  variant="ghost"
                  label="Restore"
                  confirmLabel="Replace the draft"
                  onConfirm={() => restore(version)}
                />
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {!all && versions.length > SHOWN ? (
        <Button flat size="sm" variant="ghost" onClick={() => setAll(true)}>
          {`Show all ${versions.length}`}
        </Button>
      ) : null}
      {versions.length > 1 ? (
        <div className="flex flex-col items-start gap-2 border-t border-subtle pt-3">
          <p className="text-body-sm text-fg-secondary">Compare two</p>
          <InlineSelect label="From version" value={before} options={options} onChange={setFrom} />
          <InlineSelect label="To version" value={after} options={options} onChange={setTo} />
          <Button flat size="sm" onClick={() => before && setComparing({ before, after })}>
            Compare
          </Button>
        </div>
      ) : null}
      {comparing ? <CompareDialog {...comparing} onClose={() => setComparing(null)} /> : null}
    </div>
  );
}

const CHANGE = { added: "Added", removed: "Removed", changed: "Changed" } as const;

function CompareDialog({ before, after, onClose }: { before: string; after: string; onClose: () => void }) {
  const diff = useQuery({ queryKey: ["script-version", after, "diff", before], queryFn: () => api.diffScriptVersions(after, before) });
  const changes = diff.data?.changes.filter((row): row is ScriptBlockChange & { change: keyof typeof CHANGE } => row.change !== "same");
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        flat
        title={diff.data ? `v${diff.data.before.versionNumber} to v${diff.data.after.versionNumber}` : "Compare versions"}
      >
        {diff.error ? (
          <ErrorState flat message={errorCopy(diff.error, "Could not compare the versions.")} onRetry={() => void diff.refetch()} />
        ) : !changes ? (
          <SkeletonRows />
        ) : changes.length === 0 ? (
          <p className="text-body-sm text-fg-secondary">The words are the same.</p>
        ) : (
          <ul className="flex max-h-96 flex-col divide-y divide-subtle overflow-y-auto">
            {changes.map((row) => (
              <li key={row.blockId} className="flex flex-col gap-1 py-2 text-body-sm">
                <p className="text-caption text-fg-muted">{CHANGE[row.change]}</p>
                {row.before ? <del className="whitespace-pre-wrap text-fg-muted">{row.before}</del> : null}
                {row.after ? <ins className="whitespace-pre-wrap text-fg-primary no-underline">{row.after}</ins> : null}
                {!row.before && !row.after ? <p className="text-fg-muted">A block without words.</p> : null}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** One version as it was, to read. */
export function VersionDialog({ versionId, onClose }: { versionId: string; onClose: () => void }) {
  const read = useQuery({ queryKey: ["script-version", versionId], queryFn: async () => (await api.getScriptVersion(versionId)).version });
  const version = read.data;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent flat title={version ? nameOf(version) : "Version"}>
        {read.error ? (
          <ErrorState flat message={errorCopy(read.error, "Could not load this version.")} onRetry={() => void read.refetch()} />
        ) : !version ? (
          <SkeletonRows />
        ) : (
          <div className="max-h-96 overflow-y-auto">
            {version.content ? (
              <ReferencesProvider blocks={version.content}>
                <ScriptBlocks blocks={version.content} renderCard={cardOf} />
              </ReferencesProvider>
            ) : (
              <p className="whitespace-pre-wrap text-body-sm text-fg-primary">{version.plainText}</p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
