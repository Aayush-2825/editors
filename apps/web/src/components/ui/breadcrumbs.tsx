"use client";

import * as React from "react";
import Link from "next/link";
import { EllipsisIcon } from "lucide-react";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./menu";

export interface Crumb {
  label: string;
  href?: string;
  /** Instead of an address, for a place within the page. */
  onSelect?: () => void;
}

/** A longer path keeps its first and last two items; the rest go into a menu. */
const MAX_VISIBLE = 4;

const Slash = () => (
  <span aria-hidden="true" className="text-fg-muted">
    /
  </span>
);

/** Where this page is: words and slashes. The last item is the page itself. */
export function Breadcrumbs({ items, label = "Breadcrumb" }: { items: readonly Crumb[]; label?: string }) {
  if (items.length === 0) return null;
  const folded = items.length > MAX_VISIBLE ? items.slice(1, -2) : [];
  const shown = folded.length > 0 ? [...items.slice(0, 1), ...items.slice(-2)] : items;
  return (
    <nav aria-label={label} className="min-w-0">
      <ol className="flex min-w-0 items-center gap-2 text-body-sm text-fg-secondary">
        {shown.map((crumb, index) => {
          const last = index === shown.length - 1;
          return (
            <React.Fragment key={`${crumb.href ?? ""}-${crumb.label}-${index}`}>
              <li className="flex min-w-0 items-center gap-2">
                {crumb.href && !last ? (
                  <Link
                    href={crumb.href}
                    className="inline-flex min-w-0 items-center hover:text-fg-strong pointer-coarse:min-h-11"
                  >
                    <span className="truncate">{crumb.label}</span>
                  </Link>
                ) : crumb.onSelect && !last ? (
                  <button
                    type="button"
                    onClick={crumb.onSelect}
                    className="inline-flex min-w-0 items-center hover:text-fg-strong pointer-coarse:min-h-11"
                  >
                    <span className="truncate">{crumb.label}</span>
                  </button>
                ) : (
                  <span aria-current={last ? "page" : undefined} className={last ? "truncate text-fg-strong" : "truncate"}>
                    {crumb.label}
                  </span>
                )}
                {last ? null : <Slash />}
              </li>
              {index === 0 && folded.length > 0 ? (
                <li className="flex items-center gap-2">
                  <Menu>
                    <MenuTrigger
                      aria-label={`Show ${folded.length} hidden ${folded.length === 1 ? "level" : "levels"}`}
                      className="inline-flex size-control-flat items-center justify-center rounded-control hover:bg-raised hover:text-fg-strong pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                    >
                      <EllipsisIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4" />
                    </MenuTrigger>
                    <MenuContent align="start">
                      {folded.map((hidden, i) => (
                        <MenuItem key={`${hidden.href ?? hidden.label}-${i}`} asChild={Boolean(hidden.href)} disabled={!hidden.href && !hidden.onSelect} onSelect={hidden.onSelect}>
                          {hidden.href ? <Link href={hidden.href}>{hidden.label}</Link> : hidden.label}
                        </MenuItem>
                      ))}
                    </MenuContent>
                  </Menu>
                  <Slash />
                </li>
              ) : null}
            </React.Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
