"use client";

import * as React from "react";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { CircleCheckIcon } from "lucide-react";
import { INBOX_TABS, type InboxItem, type InboxTab } from "@repo/shared";
import { INBOX_SHORTCUTS, INBOX_WHEN, ShortcutsButton } from "@/components/shell/shortcuts-button";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { EmptyState, ErrorState, FilterBar, LoadMore, PageHeader, RowList, Section, SegmentedControl, SkeletonRows } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy } from "@/lib/reason-copy";
import { unreadOf, useInboxChange, useInboxCounts, useInboxList } from "@/lib/use-inbox";
import { useMinWidth } from "@/lib/use-min-width";
import { rowsIn, useRowKeys } from "@/lib/use-row-keys";
import { useStudioOnly } from "@/lib/use-studio-only";
import { InboxPreview } from "./inbox-preview";
import { InboxRow, asksForAction } from "./inbox-row";

const TAB: Record<InboxTab, { label: string; empty: string }> = {
  needs_review: { label: "Needs my review", empty: "No review waits for you." },
  mentions: { label: "Mentions", empty: "Nobody has mentioned you." },
  assigned: { label: "Assigned to me", empty: "Nothing new was assigned to you." },
  updates: { label: "Updates", empty: "No updates." },
};

/** `/inbox`: the reviews that wait for one, and what has happened (ARCHITECTURE F10, DESIGN_SYSTEM 6.6). */
export function InboxPage() {
  const { isStudio, workspace, hasFailed, retry } = useStudioOnly();
  return (
    <AppStudioFrame mode="tenant" workspaceName="Studio" breadcrumbs={[{ label: "Inbox" }]} pageTitle="Inbox">
      {isStudio ? <Inbox slug={workspace?.workspace.slug ?? null} /> : null}
      {hasFailed ? <ErrorState flat message="Could not load your Inbox." onRetry={retry} /> : null}
    </AppStudioFrame>
  );
}

function Inbox({ slug }: { slug: string | null }) {
  const [tab, setTab] = useQueryState("tab", parseAsStringLiteral(INBOX_TABS).withDefault("needs_review"));
  const [chosenId, setChosenId] = React.useState<string | null>(null);
  const { push } = useToast();
  const change = useInboxChange();
  const counts = useInboxCounts(slug);
  const list = useInboxList(tab);
  // Whatever the tab: opening a review also reads the update that asked for it.
  const updates = useInboxList("updates");
  const hasPreview = useMinWidth(1280);

  // One that is being read keeps its place.
  const isPinned = (item: InboxItem) => asksForAction(item) && (!item.isRead || item.id === chosenId);
  const pinned = list.items.filter(isPinned);
  const rest = list.items.filter((item) => !isPinned(item));
  const shown = [...pinned, ...rest];
  const chosen = list.loading ? undefined : shown.find(({ id }) => id === chosenId);

  const listRef = React.useRef<HTMLDivElement>(null);
  const leaving = React.useRef<{ id: string; at: number } | null>(null);
  const finish = (item: InboxItem) => {
    if (item.kind === "review") return push({ message: "This stays here until you have reviewed it.", tone: "neutral" });
    leaving.current = { id: item.id, at: shown.findIndex(({ id }) => id === item.id) };
    change({ id: item.id, done: true });
  };
  useRowKeys(listRef, (index) => shown[index] && finish(shown[index]));
  React.useEffect(() => {
    const left = leaving.current;
    if (!left || shown.some(({ id }) => id === left.id)) return;
    leaving.current = null;
    // On to what took its place, so that E can be pressed again.
    const rows = rowsIn(listRef.current);
    (rows[Math.min(left.at, rows.length - 1)] ?? listRef.current)?.focus();
  });

  const read = (item: InboxItem, isRead: boolean) => {
    if (item.kind === "notification" && item.isRead !== isRead) change({ id: item.id, read: isRead });
  };
  const open = (item: InboxItem) => {
    read(item, true);
    if (item.kind !== "review") return;
    for (const same of updates.items) {
      if (same.kind === "notification" && same.type === "review_requested" && same.linkUrl === item.linkUrl) read(same, true);
    }
  };
  const row = (item: InboxItem, waits: boolean) => (
    <InboxRow
      key={item.id}
      item={item}
      waits={waits}
      current={hasPreview && item.id === chosenId}
      onSelect={
        hasPreview
          ? () => {
              setChosenId(item.id);
              read(item, true);
            }
          : undefined
      }
      onOpen={() => open(item)}
      onRead={(isRead) => read(item, isRead)}
      onDone={() => finish(item)}
    />
  );

  const { label, empty } = TAB[tab];
  const isCaughtUp = counts !== undefined && counts.needs_review + unreadOf(counts) === 0 && (tab === "needs_review" || tab === "updates");
  return (
    <div className="flex min-w-0 items-start gap-6">
      <div ref={listRef} tabIndex={-1} className="flex min-w-0 flex-1 flex-col gap-4 pt-4 outline-none">
        <PageHeader flat title="Inbox" tools={<ShortcutsButton shortcuts={INBOX_SHORTCUTS} when={INBOX_WHEN} />} />
        <FilterBar>
          <SegmentedControl
            aria-label="Show"
            className="flex-wrap"
            options={INBOX_TABS.map((value) => ({ value, label: counts?.[value] ? `${TAB[value].label} ${counts[value]}` : TAB[value].label }))}
            value={tab}
            onChange={(next) => {
              setChosenId(null);
              void setTab(next);
            }}
          />
        </FilterBar>
        {list.error && !list.first ? (
          <ErrorState flat message={errorCopy(list.error, "Could not load your Inbox.")} onRetry={() => void list.reload()} />
        ) : list.loading ? (
          <SkeletonRows />
        ) : (
          <div>
            {pinned.length > 0 ? (
              <>
                <Section title="Needs action" count={pinned.length}>
                  <RowList aria-label="Needs action">{pinned.map((item) => row(item, true))}</RowList>
                </Section>
                {rest.length > 0 ? (
                  <Section divided title={label}>
                    <RowList aria-label={label}>{rest.map((item) => row(item, false))}</RowList>
                  </Section>
                ) : null}
              </>
            ) : rest.length > 0 ? (
              <RowList aria-label={label}>{rest.map((item) => row(item, item.kind === "review"))}</RowList>
            ) : list.hasMore ? null : (
              <EmptyState flat icon={<CircleCheckIcon strokeWidth={ICON_STROKE} />} message={isCaughtUp ? "You're caught up." : empty} />
            )}
            {list.hasMore ? <LoadMore flat loading={list.loadingMore} onClick={list.loadMore} /> : null}
          </div>
        )}
      </div>
      {hasPreview && shown.length > 0 && !list.loading ? (
        <InboxPreview item={chosen} onOpen={open} onRead={read} onDone={finish} />
      ) : null}
    </div>
  );
}
