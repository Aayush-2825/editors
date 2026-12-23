"use client";

import type * as React from "react";
import dynamic from "next/dynamic";
import { useSelectedLayoutSegment } from "next/navigation";
import { BaseProviders } from "@/components/base-providers";

/**
 * Loaded only where staff work: neither the portal nor a share link downloads the
 * socket, the notifications or the uploads, or asks for a workspace session.
 */
const StaffProviders = dynamic(() => import("@/components/providers").then((module) => module.StaffProviders));

/** The first part of the address of what is not the studio. */
const OUTSIDE: ReadonlySet<string> = new Set(["portal", "share", "admin"]);

/**
 * In the root layout, above every page, so that an upload or the chat's connection
 * outlives the page it was started on.
 */
export function RouteProviders({ children }: { children: React.ReactNode }) {
  const segment = useSelectedLayoutSegment();
  return (
    <BaseProviders>
      {segment !== null && OUTSIDE.has(segment) ? children : <StaffProviders>{children}</StaffProviders>}
    </BaseProviders>
  );
}
