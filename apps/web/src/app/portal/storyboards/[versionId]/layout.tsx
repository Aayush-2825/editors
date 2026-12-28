import type * as React from "react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Storyboard review" };

/** Only for the title: the page itself runs in the browser. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
