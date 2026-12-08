"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import {
  Button,
  Input,
  Label,
  RenderBar,
  toast,
} from "@repo/ui";
import { VideoReviewPlayer } from "@/components/video/video-review-player";
import {
  api,
  ApiClientError,
  getApiBaseUrl,
  type ShareViewResponse,
} from "@/lib/api-client";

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
    const firstVer = res.assets[0]?.versions[0]?.id ?? null;
    setSelectedVersionId((prev) => prev ?? firstVer);
  }, [token]);

  React.useEffect(() => {
    let active = true;
    api
      .getShareView(token)
      .then((res) => {
        if (!active) return;
        setShare(res);
        setSelectedVersionId(res.assets[0]?.versions[0]?.id ?? null);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Share link is invalid or expired.",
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
        err instanceof ApiClientError
          ? err.message
          : "Could not start guest review.",
      );
    }
  };

  const apiBase = getApiBaseUrl().replace(/\/+$/, "");

  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#0B0B0D] p-6 text-foreground">
        <RenderBar label="Loading review" />
      </div>
    );
  }

  if (error || !share) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#0B0B0D] p-6 text-foreground">
        <div className="max-w-md rounded-2xl border border-border bg-[#141417] p-6 text-sm text-muted-foreground">
          {error ?? "Share link unavailable."}
        </div>
      </div>
    );
  }

  const activeAsset =
    share.assets.find((a) =>
      a.versions.some((v) => v.id === selectedVersionId),
    ) ?? share.assets[0];
  const activeVersion =
    activeAsset?.versions.find((v) => v.id === selectedVersionId) ??
    activeAsset?.versions[0];

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="flex h-12 items-center justify-between border-b border-border px-4 md:px-8">
        <span className="text-sm font-medium">{share.workspaceName}</span>
        {share.guest ? (
          <span className="text-xs text-muted-foreground">
            Reviewing as {share.guest.name}
          </span>
        ) : null}
      </header>

      <main className="mx-auto max-w-6xl p-4 md:p-8">
        {share.requiresPasscode || (share.requiresGuestEntry && !activeVersion) ? (
          <form
            onSubmit={handleGuestSubmit}
            className="mx-auto max-w-md space-y-4 rounded-md border border-border bg-card p-6"
          >
            <h1 className="text-xl font-medium">Enter review room</h1>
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
        ) : activeAsset && activeVersion ? (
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

            <VideoReviewPlayer
              title={activeAsset.title}
              hlsMasterUrl={`${apiBase}/api/v1/share/${encodeURIComponent(token)}/hls/${encodeURIComponent(activeVersion.id)}/master.m3u8`}
              version={{
                ...activeVersion,
                isClientVisible: true,
              }}
              versions={activeAsset.versions}
              comments={(share.comments ?? []).filter(
                (c) => c.versionId === activeVersion.id,
              )}
              annotations={(share.annotations ?? []).filter(
                (a) => a.versionId === activeVersion.id,
              )}
              approvals={(share.approvals ?? []).filter(
                (a) => a.versionId === activeVersion.id,
              )}
              canComment={Boolean(share.canComment) && !share.requiresGuestEntry}
              canApprove={Boolean(share.canApprove) && !share.requiresGuestEntry}
              canDownload={Boolean(share.canDownload)}
              isPresentationMode={share.mode === "presentation"}
              onSelectVersion={setSelectedVersionId}
              onDownload={async () => {
                const { downloadUrl } = await api.getShareDownloadUrl(
                  token,
                  activeVersion.id,
                );
                window.open(downloadUrl, "_blank", "noopener,noreferrer");
              }}
              onPostComment={async (input) => {
                await api.postShareComment(token, activeVersion.id, input);
                await loadShare();
              }}
              onSubmitReview={async (decision, note) => {
                await api.submitShareReview(
                  token,
                  activeVersion.id,
                  decision,
                  note,
                );
                toast.success("Decision recorded.");
                await loadShare();
              }}
            />
          </div>
        ) : (
          <div className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
            No client-visible cuts are available on this link.
          </div>
        )}
      </main>
    </div>
  );
}
