import type * as React from "react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Video" };

/** Only for the title: the page itself runs in the browser, and cannot give one. */
export default function VideoLayout({ children }: { children: React.ReactNode }) {
  return children;
}
