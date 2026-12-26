import type * as React from "react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Script" };

/** Only for the title: the page itself runs in the browser, and cannot give one. */
export default function ScriptLayout({ children }: { children: React.ReactNode }) {
  return children;
}
