"use client";

import { GuestShell } from "@/components/shell/guest-shell";
import * as React from "react";
import { useParams } from "next/navigation";
import {
  Button,
  Input,
  Label,
  RenderBar,
  toast,
} from "@repo/ui";
import { commentAccess, externalNotes } from "@/components/review/notes";
import { ReviewBar } from "@/components/review/review-bar";
import { ReviewHeader } from "@/components/review/review-header";
import { ReviewSurface } from "@/components/review/review-surface";
import { toPlayerVersion } from "@/lib/external-review";
import {
  api,
  ApiClientError,
  getApiBaseUrl,
  type ShareViewResponse,
} from "@/lib/api-client";
import { authErrorMessage } from "@/lib/auth-errors";
import { errorCopy } from "@/lib/reason-copy";
import { CLIENT_REVIEW_STATUS } from "@/lib/review-status";

const firstVersionId = (share: ShareViewResponse) =>
  share.deliverables[0]?.currentVersion?.id ?? share.versions[0]?.id ?? null;

export default function PublicShareReviewPage() {
  const params = useParams<{ token: string }>();
  const token = params.token;

  const [share, setShare] = React.useState<ShareViewResponse | null>(null);
  const [selectedVersionId, setSelectedVersionId] = React.useState<string | null>(
    null,
  );
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [guestName, setGuestName] = React.useState("");
  const [guestEmail, setGuestEmail] = React.useState("");
  const [passcode, setPasscode] = React.useState("");
  const [notifyOnReplies, setNotifyOnReplies] = React.useState(false);

  const loadShare = React.useCallback(async () => {
    const res = await api.getShareView(token);
    setShare(res);
    setSelectedVersionId((prev) => prev ?? firstVersionId(res));
  }, [token]);

  React.useEffect(() => {
    let active = true;
    api
      .getShareView(token)
      .then((res) => {
        if (!active) return;
        setShare(res);
        setSelectedVersionId(firstVersionId(res));
      })
      .catch((err) => {
        if (!active) return;
        setError(
          errorCopy(err, "Share link is invalid or expired."),
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleGuestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createGuestSession(token, {
        name: guestName,
        email: guestEmail,
        passcode: passcode || undefined,
        notifyOnReplies,
      });
      toast.success("Signed in as guest reviewer.");
      await loadShare();
    } catch (err) {
      toast.error(
        err instanceof ApiClientError && err.status === 429
          ? authErrorMessage(err, "Could not start guest review.")
          : errorCopy(err, "Could not start guest review."),
      );
    }
  };

  const apiBase = getApiBaseUrl().replace(/\/+$/, "");

  if (loading) {
    return (
      <GuestShell>
        <div className="flex flex-1 items-center justify-center p-6">
          <RenderBar label="Loading review" />
        </div>
      </GuestShell>
    );
  }

  if (error || !share) {
    return (
      <GuestShell>
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-2xl border border-border bg-surface p-6 text-sm text-muted-foreground">
            {error ?? "Share link unavailable."}
          </div>
        </div>
      </GuestShell>
    );
  }

  const activeVersion =
    share.versions.find((v) => v.id === selectedVersionId) ?? share.versions[0];
  const activeDeliverable = share.deliverables.find((d) => d.id === activeVersion?.deliverableId);
  const activeComments = share.comments.filter((c) => c.versionId === activeVersion?.id);

  return (
    <GuestShell workspaceName={share.workspaceName} reviewerName={share.guest?.name}>
      <div className="mx-auto w-full max-w-6xl py-4 md:py-6">
        {share.requiresPasscode || (share.requiresGuestEntry && !activeVersion) ? (
          <form
            onSubmit={handleGuestSubmit}
            className="mx-auto max-w-md space-y-4 rounded-md border border-border bg-card p-6"
          >
            <h1 className="text-h1 tracking-heading">Enter review room</h1>
            <p className="text-sm text-muted-foreground">
              Provide your name and email so feedback is attributed to you.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="guest-name">Name</Label>
              <Input
                id="guest-name"
                required
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                className="min-h-11"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="guest-email">Email</Label>
              <Input
                id="guest-email"
                type="email"
                required
                value={guestEmail}
                onChange={(e) => setGuestEmail(e.target.value)}
                className="min-h-11"
              />
            </div>
            {share.requiresPasscode ? (
              <div className="space-y-1.5">
                <Label htmlFor="guest-passcode">Passcode</Label>
                <Input
                  id="guest-passcode"
                  type="password"
                  required
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  className="min-h-11"
                />
              </div>
            ) : null}
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={notifyOnReplies}
                onChange={(e) => setNotifyOnReplies(e.target.checked)}
              />
              Email me when someone replies to my notes
            </label>
            <Button type="submit" className="min-h-11 w-full">
              Open video
            </Button>
          </form>
        ) : activeDeliverable && activeVersion ? (
          <div className="space-y-6">
            {share.requiresGuestEntry ? (
              <form
                onSubmit={handleGuestSubmit}
                className="flex flex-wrap items-end gap-3 rounded-md border border-border bg-card p-4"
              >
                <div className="flex-1 min-w-44 space-y-1">
                  <Label htmlFor="inline-guest-name">Your name</Label>
                  <Input
                    id="inline-guest-name"
                    required
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    className="min-h-11"
                  />
                </div>
                <div className="flex-1 min-w-48 space-y-1">
                  <Label htmlFor="inline-guest-email">Your email</Label>
                  <Input
                    id="inline-guest-email"
                    type="email"
                    required
                    value={guestEmail}
                    onChange={(e) => setGuestEmail(e.target.value)}
                    className="min-h-11"
                  />
                </div>
                <Button type="submit" className="min-h-11">
                  Continue as reviewer
                </Button>
              </form>
            ) : null}

            <ReviewHeader
              title={activeDeliverable.name}
              perm={activeVersion._perm}
              downloadUrl={() => api.getShareDownloadUrl(token, activeVersion.id)}
            />
            <ReviewSurface
              src={`${apiBase}/api/v1/share/${encodeURIComponent(token)}/hls/${encodeURIComponent(activeVersion.id)}/master.m3u8`}
              version={toPlayerVersion(activeVersion)}
              deliverableId={activeDeliverable.id}
              viewer="external"
              canChooseAudience={false}
              {...commentAccess(activeVersion._perm)}
              presentation={share.mode === "presentation"}
              notes={externalNotes(activeComments)}
              bar={
                <ReviewBar
                  versions={share.versions.filter((v) => v.deliverableId === activeDeliverable.id)}
                  currentId={activeVersion.id}
                  onSelectVersion={setSelectedVersionId}
                  status={CLIENT_REVIEW_STATUS[activeVersion.reviewStatus]}
                />
              }
              onPost={async (draft) => {
                await api.postShareComment(token, activeVersion.id, draft);
                await loadShare();
              }}
              // A guest is never offered it: their `_perm` does not allow resolving.
              onResolve={async () => {}}
            />
          </div>
        ) : (
          <div className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
            No client-visible cuts are available on this link.
          </div>
        )}
      </div>
    </GuestShell>
  );
}
