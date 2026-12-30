"use client";

import * as React from "react";
import {
  ActionMenu,
  MediaGrid,
  MediaGlyph,
  MediaItem,
  Row,
  RowList,
  StatusLabel,
  type GlyphShape,
  type StatusName,
  type ViewMode,
} from "@/components/ui";
import type { DragProps } from "@/lib/use-drag-move";

export interface NodeItem {
  key: string;
  title: string;
  href: string;
  /** In a row. */
  icon: React.ReactNode;
  /** In the grid. */
  shape: GlyphShape;
  /** What it holds, in words. */
  inside: string;
  status?: { label: string; status: StatusName };
  due?: string | null;
  /** `MenuItem`s, or nothing for someone who can do nothing with it. */
  menu?: React.ReactNode;
  dragProps?: DragProps;
}

/** Clients, folders or projects as rows or as drawings. */
export function NodeCollection({ label, mode, items }: { label: string; mode: ViewMode; items: readonly NodeItem[] }) {
  if (mode === "grid") {
    return (
      <MediaGrid aria-label={label} pairs>
        {items.map(({ key, title, href, shape, inside, status, due, menu, dragProps }) => (
          <MediaItem
            key={key}
            dragProps={dragProps}
            title={title}
            href={href}
            lines={due ? [inside, due] : [inside]}
            picture={<MediaGlyph shape={shape} />}
            menu={menu}
            meta={status ? [<StatusLabel key="status" {...status} />] : []}
          />
        ))}
      </MediaGrid>
    );
  }
  return (
    <RowList aria-label={label}>
      {items.map(({ key, title, href, icon, inside, status, due, menu, dragProps }) => (
        <Row
          key={key}
          dragProps={dragProps}
          title={title}
          href={href}
          leading={icon}
          meta={
            <span className="flex items-center gap-4">
              {status ? (
                <>
                  <StatusLabel {...status} className="md:w-24" />
                  <span className="w-28 max-md:hidden">{due}</span>
                </>
              ) : null}
              <span className={status ? "w-36 truncate text-right max-md:hidden" : "w-36 truncate text-right"}>{inside}</span>
            </span>
          }
          trailing={menu ? <ActionMenu title={title}>{menu}</ActionMenu> : undefined}
        />
      ))}
    </RowList>
  );
}
