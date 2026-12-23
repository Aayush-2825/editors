import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { PendingDuplicate } from "@/lib/upload-queue";

/** Closing it any other way uploads nothing. */
export function DuplicateDialog({ pending }: { pending: PendingDuplicate | null }) {
  const cancel = React.useRef<HTMLButtonElement>(null);
  if (!pending) return null;
  const { suggestion, choose } = pending;
  const same = suggestion.match === "content";

  return (
    <Dialog open onOpenChange={(open) => !open && choose("cancel")}>
      <DialogContent
        flat
        title={
          same
            ? `This exact file is already uploaded as v${suggestion.matchedVersionNumber} of ${suggestion.name}, add anyway?`
            : `This looks like a new version of ${suggestion.name}.`
        }
        aria-describedby={undefined}
        // The same file again is usually a mistake, so Cancel is the default there.
        onOpenAutoFocus={
          same
            ? (event) => {
                event.preventDefault();
                cancel.current?.focus();
              }
            : undefined
        }
        footer={
          same ? (
            <>
              <Button flat ref={cancel} variant="primary" onClick={() => choose("cancel")}>
                Cancel
              </Button>
              <Button flat variant="secondary" onClick={() => choose("separate")}>
                Add anyway
              </Button>
            </>
          ) : (
            <>
              <Button flat variant="secondary" onClick={() => choose("separate")}>
                Keep as separate
              </Button>
              <Button flat variant="primary" onClick={() => choose("new_version")}>
                {`Add as v${suggestion.nextVersionNumber}`}
              </Button>
            </>
          )
        }
      >
        {null}
      </DialogContent>
    </Dialog>
  );
}
