import type * as React from "react";
import type { Metadata } from "next";

export const metadata: Metadata = {
  // The template again: a plain title here would take it from the script's own page.
  title: { default: "Scripts", template: "%s | Codec Studio" },
};

/** Only for the title: the page itself runs in the browser, and cannot give one. */
export default function ScriptsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
