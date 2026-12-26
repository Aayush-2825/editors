import type * as React from "react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Set a new password" };

/** Only for the title: the page itself runs in the browser, and cannot give one. */
export default function SetANewPasswordLayout({ children }: { children: React.ReactNode }) {
  return children;
}
