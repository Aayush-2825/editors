import type * as React from "react";
import { PlatformFrame } from "@/components/platform/platform-frame";

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <PlatformFrame>{children}</PlatformFrame>;
}
