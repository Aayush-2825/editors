"use client";

import * as React from "react";
import { EllipsisIcon } from "lucide-react";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { IconButton } from "./icon-button";
import { Menu, MenuContent, MenuTrigger } from "./menu";

export interface ActionMenuProps {
  /** What the actions are for: the title of the row or the item. */
  title: string;
  /** `MenuItem`s. */
  children: React.ReactNode;
}

/** The one menu of a row or an item, behind an icon button that is always visible. */
export function ActionMenu({ title, children }: ActionMenuProps) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <IconButton label={`Actions for ${title}`} icon={<EllipsisIcon strokeWidth={ICON_STROKE} />} />
      </MenuTrigger>
      <MenuContent align="end">{children}</MenuContent>
    </Menu>
  );
}
