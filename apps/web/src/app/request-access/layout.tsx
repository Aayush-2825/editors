import type * as React from "react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Request access" };

/** Only for the title: the page itself runs in the browser, and cannot give one. */
export default function RequestAccessLayout({ children }: { children: React.ReactNode }) {
  return children;
}
