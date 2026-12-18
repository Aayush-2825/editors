"use client";

import * as React from "react";
import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import {
  denormalizeExcalidrawElements,
  normalizeExcalidrawElements,
  type NormalizedAnnotationElement,
} from "@repo/shared";
import { annotationStroke } from "@/lib/design-tokens";

export interface ExcalidrawOverlayProps {
  width: number;
  height: number;
  readOnly?: boolean;
  initialNormalizedElements: readonly NormalizedAnnotationElement[];
  onElementsChange?: (elements: NormalizedAnnotationElement[]) => void;
}

const STATIC_UI_OPTIONS = {
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: true,
    export: false,
    loadScene: false,
    saveToActiveFile: false,
    toggleTheme: false,
  },
} as const;

const READONLY_UI_OPTIONS = {
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: false,
    export: false,
    loadScene: false,
    saveToActiveFile: false,
    toggleTheme: false,
  },
} as const;

export const ExcalidrawOverlay = React.memo(function ExcalidrawOverlay({
  width,
  height,
  readOnly = false,
  initialNormalizedElements,
  onElementsChange,
}: ExcalidrawOverlayProps) {
  const safeW = width > 0 ? width : 960;
  const safeH = height > 0 ? height : 540;

  const callbackRef = React.useRef(onElementsChange);
  callbackRef.current = onElementsChange;

  const sizeRef = React.useRef({ w: safeW, h: safeH });
  sizeRef.current = { w: safeW, h: safeH };

  // Compute initialData once per mount so Excalidraw never re-initializes on parent re-renders.
  const [initialData] = React.useState(() => ({
    elements: denormalizeExcalidrawElements(
      initialNormalizedElements,
      safeW,
      safeH,
    ) as never,
    appState: {
      viewBackgroundColor: "transparent",
      currentItemStrokeColor: annotationStroke,
      currentItemStrokeWidth: 2,
    },
  }));

  const handleChange = React.useCallback(
    (elements: readonly { isDeleted?: boolean }[]) => {
      if (!callbackRef.current || readOnly) return;
      const active = elements.filter((el) => !el.isDeleted);
      callbackRef.current(
        normalizeExcalidrawElements(
          active as unknown as Record<string, unknown>[],
          sizeRef.current.w,
          sizeRef.current.h,
        ),
      );
    },
    [readOnly],
  );

  return (
    <div className="absolute inset-0 z-20">
      <Excalidraw
        theme="dark"
        viewModeEnabled={readOnly}
        initialData={initialData}
        UIOptions={readOnly ? READONLY_UI_OPTIONS : STATIC_UI_OPTIONS}
        onChange={handleChange}
      />
    </div>
  );
});
