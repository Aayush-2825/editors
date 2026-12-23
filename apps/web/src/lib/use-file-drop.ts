"use client";

import * as React from "react";
import { readDrop, type Dropped } from "./folder-drop";

/** From disk, and not something of the page that is being moved. */
const hasFiles = (event: React.DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;

/** Makes an element take files and folders from disk. `over` while they are held above it. */
export function useFileDrop(onDropped: (dropped: Dropped) => void) {
  const [over, setOver] = React.useState(false);
  return {
    over,
    props: {
      onDragOver: (event: React.DragEvent) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver(true);
      },
      onDragLeave: (event: React.DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (event: React.DragEvent) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setOver(false);
        void readDrop(event.dataTransfer).then(onDropped);
      },
    },
  };
}
