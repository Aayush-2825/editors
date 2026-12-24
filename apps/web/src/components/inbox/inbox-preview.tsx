import Link from "next/link";
import type { InboxItem } from "@repo/shared";
import { Button } from "@/components/ui";
import { flatButtonVariants } from "@/components/ui/button";
import { since } from "@/lib/since";
import { actionOf, wordsOf } from "./inbox-row";

export interface InboxPreviewProps {
  /** The chosen item, if one is. */
  item: InboxItem | undefined;
  onOpen: (item: InboxItem) => void;
  onRead: (item: InboxItem, read: boolean) => void;
  onDone: (item: InboxItem) => void;
}

/** The whole text of the chosen item, beside the list. It takes no focus, so J and K go on in the list. */
export function InboxPreview({ item, onOpen, onRead, onDone }: InboxPreviewProps) {
  return (
    <aside
      aria-label="Preview"
      className="sticky top-topbar -mr-gutter flex h-below-topbar w-panel shrink-0 flex-col gap-4 overflow-y-auto border-l border-subtle px-4 py-4"
    >
      {item ? (
        <>
          <h2 className="text-section break-words text-fg-strong">{item.title}</h2>
          <div className="flex flex-col gap-1 text-body-sm break-words text-fg-secondary">
            {wordsOf(item).map((words, line) => (
              // A project and a body can read the same.
              <p key={`${line}:${words}`}>{words}</p>
            ))}
            <p className="text-fg-muted">{`${since(item.createdAt)} ago`}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {item.linkUrl === null ? null : (
              <Link href={item.linkUrl} onClick={() => onOpen(item)} className={flatButtonVariants({ variant: "primary" })}>
                {actionOf(item)}
              </Link>
            )}
            {item.kind === "notification" ? (
              <>
                <Button flat onClick={() => onRead(item, !item.isRead)}>
                  {item.isRead ? "Mark as unread" : "Mark as read"}
                </Button>
                <Button flat onClick={() => onDone(item)}>
                  Done
                </Button>
              </>
            ) : null}
          </div>
        </>
      ) : (
        <p className="text-body-sm text-fg-muted">Choose an item to read it here.</p>
      )}
    </aside>
  );
}
