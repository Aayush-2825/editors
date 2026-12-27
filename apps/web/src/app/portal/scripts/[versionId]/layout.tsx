import type * as React from "react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Script review" };

/** Only for the title: the page itself runs in the browser, and cannot give one. */
export default function ScriptReviewLayout({ children }: { children: React.ReactNode }) {
  return children;
}
