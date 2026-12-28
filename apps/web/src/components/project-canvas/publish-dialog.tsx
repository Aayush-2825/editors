"use client";

/**
 * What the client would be shown, from the server, before it is published: and in words, what
 * stays behind. Publishing again replaces it; withdrawing takes it away.
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { SkeletonRows } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { canvasApi } from "@/lib/canvas-api";
import type { OutsideCanvas } from "@/lib/canvas-wire";
import { errorCopy } from "@/lib/reason-copy";
import { useIntent } from "@/lib/use-intent";

/** A card of a publication in a line of words. */
export function outsideTitle({ view }: OutsideCanvas["items"][number]) {
  if ("name" in view) return `${view.name} · version ${view.versionNumber}`;
  if ("text" in view) return view.text;
  return `Frame ${view.shotNumber ?? ""}${view.caption ? `: ${view.caption}` : ""}`;
}

export interface PublishDialogProps {
  projectId: string;
  publication: { id: string; number: number; publishedAt: string } | null;
  mayShare: boolean;
  onClose: () => void;
  onChanged: () => void;
}

export function PublishDialog({ projectId, publication, mayShare, onClose, onChanged }: PublishDialogProps) {
  const { push } = useToast();
  const intent = useIntent();
  const preview = useQuery({ queryKey: ["canvas", projectId, "preview"], queryFn: () => canvasApi.preview(projectId), gcTime: 0, retry: false });
  const [tellClient, setTellClient] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [link, setLink] = React.useState<string | null>(null);

  const act = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      push({ message: errorCopy(error, fallback), tone: "urgent" });
    }
    setBusy(false);
  };
  const publish = () =>
    act(async () => {
      const { publication: made } = await intent({ tellClient }, (body, key) => canvasApi.publish(projectId, body.tellClient, key));
      push({ message: `Publication ${made.number} is shown to the client.` });
      onChanged();
      onClose();
    }, "It could not be published.");

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        flat
        title="Client preview"
        description="The client is shown only videos, storyboard frames and script blocks that they may already see."
        footer={
          <>
            <Button flat variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button flat variant="primary" loading={busy} inert={!preview.data || preview.data.items.length === 0} onClick={() => void publish()}>
              Publish
            </Button>
          </>
        }
      >
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
          {publication ? (
            <p className="text-body-sm text-fg-secondary">{`Publication ${publication.number} was published ${new Date(publication.publishedAt).toLocaleDateString([], { dateStyle: "medium" })}.`}</p>
          ) : null}
          <p className="text-body-sm text-status-attention-fg">Notes, tasks, raw files, people and the canvas’s own ids are never shown.</p>
          {preview.error ? (
            <ErrorState flat message={errorCopy(preview.error, "Could not load the preview.")} onRetry={() => void preview.refetch()} />
          ) : !preview.data ? (
            <SkeletonRows />
          ) : (
            <>
              <p className="text-body-sm text-fg-primary">{`${preview.data.hidden} ${preview.data.hidden === 1 ? "item stays" : "items stay"} with the team`}</p>
              {preview.data.items.length === 0 ? (
                <p className="text-body-sm text-fg-muted">Nothing on this canvas can be shown to the client yet.</p>
              ) : (
                <ul aria-label="What the client sees" className="flex flex-col divide-y divide-subtle">
                  {preview.data.items.map((item) => (
                    <li key={item.ordinal} className="line-clamp-2 py-2 text-body-sm text-fg-primary">
                      {outsideTitle(item)}
                    </li>
                  ))}
                </ul>
              )}
              <label className="flex min-h-11 items-center gap-2 text-body-sm text-fg-primary">
                <Checkbox checked={tellClient} onCheckedChange={(next) => setTellClient(next === true)} />
                Tell the client
              </label>
            </>
          )}
          {publication ? (
            <div className="flex flex-wrap gap-2 border-t border-subtle pt-3">
              {mayShare ? (
                <Button
                  flat
                  variant="ghost"
                  inert={busy}
                  onClick={() =>
                    void act(async () => {
                      const { token } = await canvasApi.createShareLink(projectId);
                      setLink(`${window.location.origin}/share/${token}`);
                    }, "The link could not be made.")
                  }
                >
                  Make a share link
                </Button>
              ) : null}
              <ConfirmButton
                label="Withdraw"
                confirmLabel="Withdraw from the client?"
                onConfirm={() =>
                  act(async () => {
                    await canvasApi.withdraw(projectId, publication.id);
                    onChanged();
                    onClose();
                  }, "It could not be withdrawn.")
                }
              />
            </div>
          ) : null}
          {link ? <Input aria-label="Share link" readOnly value={link} onFocus={(event) => event.target.select()} /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
