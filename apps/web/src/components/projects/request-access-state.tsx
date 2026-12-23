"use client";

import * as React from "react";
import { LockIcon } from "lucide-react";
import { PROJECT_ACCESS_MESSAGE_MAX } from "@repo/shared";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy } from "@/lib/reason-copy";
import { fetchAllProjects } from "@/lib/use-cursor-list";

/**
 * The no-access state of a project or version link. It names nothing: the
 * editor learns no more than the link already told them.
 */
export function RequestAccessState({ projectId, fallback }: { projectId: string; fallback: string }) {
  const { push } = useToast();
  const [canAsk, setCanAsk] = React.useState<boolean | null>(null);
  const [message, setMessage] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  // One per message, so a retry after a lost response is the same request.
  const [key, setKey] = React.useState(() => crypto.randomUUID());

  React.useEffect(() => {
    let active = true;
    // A list cut at the cap can only offer to ask for a project they already
    // have, and this state shows only after that project refused to load.
    fetchAllProjects()
      .then(({ items, first }) => {
        if (!active) return;
        const has = items.some((project) => project.id === projectId);
        setCanAsk(!has && (first._perm?.actions.includes("request_project_access") ?? false));
      })
      .catch(() => active && setCanAsk(false));
    return () => {
      active = false;
    };
  }, [projectId]);

  if (canAsk === null) return null;
  const icon = <LockIcon strokeWidth={ICON_STROKE} />;
  if (!canAsk) return <EmptyState flat icon={icon} message={fallback} />;
  if (sent) {
    return <EmptyState flat icon={icon} message="Request sent. You will be notified when it is decided." />;
  }

  const send = async () => {
    setSending(true);
    try {
      const note = message.trim();
      await api.requestProjectAccess(projectId, note ? { message: note } : {}, key);
      setSent(true);
    } catch (error) {
      push({ message: errorCopy(error), tone: "urgent" });
    } finally {
      setSending(false);
    }
  };

  return (
    <EmptyState
      flat
      icon={icon}
      message="You do not have access to this. Ask a project manager for it."
      action={
        <div className="flex w-full max-w-sm flex-col items-center gap-2">
          <Textarea
            aria-label="Message to the project manager (optional)"
            placeholder="Add a message (optional)"
            maxLength={PROJECT_ACCESS_MESSAGE_MAX}
            value={message}
            onChange={(event) => {
              setMessage(event.target.value);
              setKey(crypto.randomUUID());
            }}
          />
          <Button flat variant="primary" loading={sending} onClick={() => void send()}>
            Request access
          </Button>
        </div>
      }
    />
  );
}
