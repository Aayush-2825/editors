"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { hasActiveSession } from "@/lib/auth-client";
import { StudioHome } from "./studio-home";
import { StudioLauncher } from "./studio-launcher";

/** `/`: Home in a workspace, and on the root domain the studios to choose from. */
export function WorkspaceHomeClient({ mode }: { mode: "control-plane" | "tenant" }) {
  const router = useRouter();
  // Asked first, so that somebody signed out makes no request that is refused.
  const signedIn = useQuery({ queryKey: ["auth-session-active", "home"], queryFn: hasActiveSession, staleTime: 0 });
  const isSignedOut = signedIn.data === false;
  React.useEffect(() => {
    if (isSignedOut) router.replace("/sign-in");
  }, [isSignedOut, router]);
  if (!signedIn.data) return null;
  return mode === "tenant" ? <StudioHome /> : <StudioLauncher />;
}
