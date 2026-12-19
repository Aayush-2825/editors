"use client";

/** The share-link button and dialog, moved unchanged from the old player. B6 replaces them. */
import * as React from "react";
import { Share2Icon } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  toast,
} from "@repo/ui";
import { errorCopy } from "@/lib/reason-copy";

export interface ShareDialogProps {
  onCreateShareLink: (input: {
    passcode?: string;
    canComment: boolean;
    canApprove: boolean;
    canDownload: boolean;
  }) => Promise<string>;
}

export function ShareDialog({ onCreateShareLink }: ShareDialogProps) {
  const [shareOpen, setShareOpen] = React.useState(false);
  const [sharePasscode, setSharePasscode] = React.useState("");
  const [shareUrl, setShareUrl] = React.useState<string | null>(null);

  const handleGenerateShare = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const url = await onCreateShareLink({
        passcode: sharePasscode.trim() || undefined,
        canComment: true,
        canApprove: true,
        canDownload: false,
      });
      setShareUrl(url);
      toast.success("Share link created.");
    } catch (err) {
      toast.error(errorCopy(err));
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setShareUrl(null);
          setShareOpen(true);
        }}
      >
        <Share2Icon className="size-3.5" />
        Share
      </Button>

      <Dialog open={shareOpen} onOpenChange={setShareOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Share for review</DialogTitle>
            <DialogDescription>
              Create an accountless review link. Guests enter their name and email before commenting or approving.
            </DialogDescription>
          </DialogHeader>
          {shareUrl ? (
            <div className="space-y-3">
              <Label htmlFor="generated-share-url">Share URL</Label>
              <Input
                id="generated-share-url"
                readOnly
                value={shareUrl}
                className="min-h-11 font-mono text-xs"
              />
              <DialogFooter>
                <Button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(shareUrl);
                    toast.success("Copied share link.");
                  }}
                >
                  Copy link
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <form onSubmit={handleGenerateShare} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="share-passcode">Optional passcode</Label>
                <Input
                  id="share-passcode"
                  type="password"
                  value={sharePasscode}
                  onChange={(e) => setSharePasscode(e.target.value)}
                  placeholder="Leave blank for open link"
                  className="min-h-11"
                />
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShareOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit">Generate link</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
