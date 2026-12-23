"use client";

/** What the page of a script and the script on a project's page share. */
import * as React from "react";
import dynamic from "next/dynamic";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import type { LiveStatus } from "./script-blocknote-editor";

/** BlockNote is large and needs a browser, so it loads when it is first shown. */
export const LazyScriptEditor = dynamic(
  () => import("./script-blocknote-editor").then((module) => module.ScriptBlockNoteEditor),
  { ssr: false, loading: () => <SkeletonRows /> },
);

export const LIVE_STATUS_LABEL: Record<LiveStatus, string> = {
  opening: "Opening",
  live: "Live",
  offline: "Offline",
  unreachable: "Offline",
  refused: "Closed",
  evicted: "Closed",
  "too-large": "Not saving",
};

const SNAPSHOT_EVERY_MS = 300_000;

/**
 * An immutable version every five minutes (ROADMAP.md). A version copies what the live
 * server stored, so none is made while this tab is cut off from it: `enabled` is for
 * someone who may write, while the script is live.
 */
export function useAutoSnapshot(scriptId: string, enabled: boolean, onSaved?: () => unknown) {
  const saved = React.useRef(onSaved);
  React.useEffect(() => {
    saved.current = onSaved;
  }, [onSaved]);
  React.useEffect(() => {
    if (!scriptId || !enabled) return;
    const timer = setInterval(() => {
      const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      void api
        .createScriptVersion(scriptId, `Auto-save ${time}`, "auto")
        .then(() => saved.current?.())
        .catch(() => undefined);
    }, SNAPSHOT_EVERY_MS);
    return () => clearInterval(timer);
  }, [scriptId, enabled]);
}
