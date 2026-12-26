import type * as React from "react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Verify email" };

/** Only for the title: the page itself runs in the browser, and cannot give one. */
export default function VerifyEmailLayout({ children }: { children: React.ReactNode }) {
  return children;
}
