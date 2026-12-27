"use client";

/** "Add to script" from the menus of Edited and Raw, to the script further down the page. */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { locked, offers } from "@/lib/perm";
import type { ScriptMedia } from "@/lib/script-media";

export const SCRIPT_SECTION_ID = "script-section";

type Take = (items: ScriptMedia[]) => void;

interface ScriptBridge {
  /** There is a script here and this person may write it. */
  canAdd: boolean;
  add: Take;
  /** The open script takes what is added; returns how to stop. */
  register: (take: Take) => () => void;
}

const NONE: ScriptBridge = { canAdd: false, add: () => {}, register: () => () => {} };
const ScriptBridgeContext = React.createContext<ScriptBridge>(NONE);
export const useScriptBridge = () => React.useContext(ScriptBridgeContext);

export function ScriptBridgeProvider({ projectId, enabled, children }: { projectId: string; enabled: boolean; children: React.ReactNode }) {
  const taker = React.useRef<Take | null>(null);
  /** Asked for before the script was open. */
  const waiting = React.useRef<ScriptMedia[]>([]);
  const list = useQuery({
    queryKey: ["scripts", { projectId }],
    queryFn: ({ signal }) => api.listScripts(undefined, { projectId, archived: "false" }, signal),
    enabled,
  });
  const perm = list.data?._perm;
  const canAdd = enabled && (list.data?.scripts.length ?? 0) > 0 && offers(perm, "write_script") && !locked(perm, "write_script");

  const add = React.useCallback<Take>((items) => {
    document.getElementById(SCRIPT_SECTION_ID)?.scrollIntoView?.({ block: "start" });
    if (taker.current) taker.current(items);
    else waiting.current = [...waiting.current, ...items];
  }, []);
  const register = React.useCallback((take: Take) => {
    taker.current = take;
    if (waiting.current.length > 0) take(waiting.current.splice(0));
    return () => {
      if (taker.current === take) taker.current = null;
    };
  }, []);
  const value = React.useMemo(() => ({ canAdd, add, register }), [canAdd, add, register]);
  return <ScriptBridgeContext value={value}>{children}</ScriptBridgeContext>;
}
