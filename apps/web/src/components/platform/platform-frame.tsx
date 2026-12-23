"use client";

import type * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { PlatformShell } from "@/components/shell/platform-shell";
import { api } from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";

const readMe = async () => ((await hasActiveSession()) ? api.getMe() : null);

/** The shell of every page below `/admin`. The page says itself who may see it. */
export function PlatformFrame({ children }: { children: React.ReactNode }) {
  const { data: me } = useQuery({ queryKey: ["platform", "me"], queryFn: readMe, retry: false });
  return (
    <PlatformShell
      user={me ? { name: me.user.name, email: me.user.email, role: me.user.isPlatformAdmin ? "platform_admin" : undefined } : null}
    >
      {children}
    </PlatformShell>
  );
}
