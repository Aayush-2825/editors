import type * as React from "react";
import type { Viewport } from "next";
import { PortalFrame } from "@/components/portal/portal-frame";

// The page gives way to the keyboard, so the composer stays above it.
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return <PortalFrame>{children}</PortalFrame>;
}
