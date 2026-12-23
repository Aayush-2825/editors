import type * as React from "react";
import type { Viewport } from "next";
import { GuestFrame } from "@/components/guest/guest-frame";

// The page gives way to the keyboard, so the composer stays above it.
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

export default async function ShareLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return (
    <GuestFrame key={token} token={decodeURIComponent(token)}>
      {children}
    </GuestFrame>
  );
}
