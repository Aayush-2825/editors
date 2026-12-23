"use client";

import * as React from "react";
import { CheckField } from "@/components/share/link-settings";
import { ActionButton } from "@/components/ui/action-button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useToast } from "@/components/ui/toast";
import { api, type Perm } from "@/lib/api-client";
import { offers } from "@/lib/perm";
import { errorCopy } from "@/lib/reason-copy";

export interface DeliverActionsProps {
  asset: { id: string; title: string; _perm: Perm };
  version: { id: string; clientDownloadEnabled?: boolean; isClientVisible: boolean; _perm: Perm };
  refresh: () => Promise<unknown>;
}

/** What is left to do with an approved version: whether the client may take the file, and handing it over. */
export function DeliverActions({ asset, version, refresh }: DeliverActionsProps) {
  const { push } = useToast();
  const [asking, setAsking] = React.useState(false);
  const canTake = version.clientDownloadEnabled === true;
  return (
    <>
      <ActionButton
        flat
        action="set_download_access"
        perm={version._perm}
        onPress={async () => {
          try {
            await api.setVideoClientDownload(version.id, !canTake, version._perm.rowVersion!);
            push({ message: canTake ? "The client can no longer download this version." : "The client can download this version.", tone: "success" });
          } catch (error) {
            push({ message: errorCopy(error), tone: "urgent" });
          }
          await refresh().catch(() => undefined);
        }}
      >
        {canTake ? "Client can download" : "Client cannot download"}
      </ActionButton>
      {offers(asset._perm, "deliver") ? (
        <ActionButton flat action="deliver" perm={asset._perm} variant="primary" onPress={() => setAsking(true)}>
          Deliver
        </ActionButton>
      ) : null}
      {asking ? <DeliverDialog asset={asset} version={version} refresh={refresh} onClose={() => setAsking(false)} /> : null}
    </>
  );
}

function DeliverDialog({ asset, version, refresh, onClose }: DeliverActionsProps & { onClose: () => void }) {
  const { push } = useToast();
  const mayOpen = version.clientDownloadEnabled !== true && version._perm.actions.includes("set_download_access");
  const [opens, setOpens] = React.useState(true);
  return (
    <FormDialog
      title={`Deliver ${asset.title}?`}
      description={
        version.isClientVisible
          ? "The client is told that the final files are ready. New versions need the video to be reopened."
          : "The client cannot see this version. Show it to them first, or they will find nothing."
      }
      submitLabel="Deliver"
      failure="It could not be delivered. Try again."
      onClose={onClose}
      onSubmit={async () => {
        try {
          // First, so that the file is there when the mail arrives. Tried again, it is not done twice:
          // what is read after a failure says that it is open.
          if (mayOpen && opens) await api.setVideoClientDownload(version.id, true, version._perm.rowVersion!);
          await api.deliverVideo(asset.id, asset._perm.rowVersion!);
          push({ message: "Delivered.", tone: "success" });
        } finally {
          await refresh().catch(() => undefined);
        }
      }}
    >
      {mayOpen ? (
        <CheckField checked={opens} onChange={setOpens}>
          Let the client download this version
        </CheckField>
      ) : null}
    </FormDialog>
  );
}
