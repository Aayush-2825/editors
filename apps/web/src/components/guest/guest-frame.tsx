"use client";

import * as React from "react";
import { LinkIcon } from "lucide-react";
import { GuestShell } from "@/components/shell/guest-shell";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { PlayerSkeleton } from "@/components/ui/skeleton";
import { ApiClientError, type ShareViewResponse } from "@/lib/api-client";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy } from "@/lib/reason-copy";
import { STATE_POLL_MS } from "@/lib/state-poll";
import { GuestShareProvider, readShare } from "@/lib/use-guest-share";

const isGone = (error: unknown) => error instanceof ApiClientError && [403, 404, 410].includes(error.status);
const isExpired = (error: unknown) => error instanceof ApiClientError && error.code === "SHARE_LINK_EXPIRED";

/** What a revoked link, an unknown one and a studio that is closed all say. */
const NOT_AVAILABLE = "This link is not available.";

/** The shell of a share link, once the link has been read: the page inside takes it from `useGuestShare`. */
export function GuestFrame({ token, children }: { token: string; children: React.ReactNode }) {
  const [share, setShare] = React.useState<ShareViewResponse | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    let active = true;
    readShare(token).then(
      (read) => active && setShare(read),
      (reason: unknown) => active && setError(reason),
    );
    return () => {
      active = false;
    };
  }, [token, attempt]);

  const reload = React.useCallback(async () => {
    try {
      const read = await readShare(token);
      setShare(read);
      return read;
    } catch (reason) {
      if (isGone(reason)) setError(reason);
      throw reason;
    }
  }, [token]);
  const value = React.useMemo(() => share && { token, share, reload }, [token, share, reload]);

  // The studio can be locked or opened while the link is open. Only that is taken from
  // the new read, so that nothing else moves under a viewer.
  const isOpen = share !== null && !error;
  React.useEffect(() => {
    if (!isOpen) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      readShare(token).then(
        (read) => setShare((now) => (now && now.workspaceStatus === read.workspaceStatus ? now : read)),
        (reason: unknown) => isGone(reason) && setError(reason),
      );
    }, STATE_POLL_MS);
    return () => clearInterval(timer);
  }, [isOpen, token]);

  return (
    <GuestShell
      workspaceName={error ? undefined : share?.workspaceName}
      reviewerName={error ? null : share?.guest?.name}
      readOnly={!error && share?.workspaceStatus === "read_only"}
    >
      {error ? (
        isGone(error) ? (
          <EmptyState
            flat
            icon={<LinkIcon strokeWidth={ICON_STROKE} />}
            message={isExpired(error) ? errorCopy(error) : NOT_AVAILABLE}
          />
        ) : (
          <ErrorState
            flat
            message={errorCopy(error, "The review could not be loaded.")}
            onRetry={() => {
              setError(null);
              setAttempt((count) => count + 1);
            }}
          />
        )
      ) : value ? (
        <GuestShareProvider value={value}>{children}</GuestShareProvider>
      ) : (
        <PlayerSkeleton />
      )}
    </GuestShell>
  );
}
