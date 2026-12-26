import type * as React from "react";
import type { Metadata } from "next";
import { PlatformFrame } from "@/components/platform/platform-frame";

export const metadata: Metadata = { title: "Platform console" };

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <PlatformFrame>{children}</PlatformFrame>;
}
