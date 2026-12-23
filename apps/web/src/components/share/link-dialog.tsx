"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";

/** Puts an address on the clipboard and says so. False when the browser did not let it. */
export function useCopyLink() {
  const { push } = useToast();
  return React.useCallback(
    async (url: string) => {
      try {
        await navigator.clipboard.writeText(url);
        push({ message: "Link copied.", tone: "success" });
        return true;
      } catch {
        return false;
      }
    },
    [push],
  );
}

/** An address to pass on: after it was made, after it was sent, or when copying it was refused. */
export function LinkDialog({
  title,
  description,
  url,
  onClose,
}: {
  title: string;
  description?: string;
  url: string;
  onClose: () => void;
}) {
  const { push } = useToast();
  const copy = useCopyLink();
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        flat
        title={title}
        description={description}
        footer={
          <>
            <Button flat variant="ghost" onClick={onClose}>
              Done
            </Button>
            <Button
              flat
              variant="primary"
              onClick={async () => {
                if (!(await copy(url))) push({ message: "Could not copy. Select the link and copy it.", tone: "urgent" });
              }}
            >
              Copy link
            </Button>
          </>
        }
      >
        <Input flat readOnly aria-label="Link" value={url} onFocus={(event) => event.target.select()} />
      </DialogContent>
    </Dialog>
  );
}
