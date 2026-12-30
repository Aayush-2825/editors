"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/cn";
import { authClient } from "@/lib/auth-client";
import { useToast } from "@/components/ui/toast";
import { MAIN_ID, SkipLink } from "./skip-link";
import { AvatarMenu } from "./top-bar";
import type { ShellUser } from "./types";

import { TooltipProvider } from "@/components/ui/tooltip";
import { CodecIcon } from "@/components/icons/codec-icons";
/**
 * Platform Admin sections. The console is a single page today, so only the
 * section that exists is listed; Users, Billing events and System join when
 * their pages do (no dead links).
 */
const SECTIONS = [{ id: "workspaces", label: "Workspaces", href: "/admin" }] as const;

/**
 * Platform Admin shell (DESIGN_SYSTEM 4.3, D17): own layout, a 3px info stripe
 * across the top and a persistent "Platform admin" label so it cannot be mistaken
 * for a tenant. No workspace search, switcher, chat or notifications: each of
 * those calls a tenant route.
 */
export function PlatformShell({
  user,
  children,
}: {
  user: ShellUser | null;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();

  const signOut = async () => {
    try {
      await authClient.signOut();
      toast.push({ message: "Signed out.", tone: "success" });
      router.push("/sign-in");
      router.refresh();
    } catch {
      toast.push({ message: "Could not sign out. Try again.", tone: "urgent" });
    }
  };

  return (
    <TooltipProvider>
    <div data-density="console" className="flex min-h-dvh flex-col bg-canvas text-fg-primary">
      <SkipLink />
      <div aria-hidden="true" className="h-0.75 shrink-0 bg-status-info" />
      <header className="flex h-topbar shrink-0 items-center gap-3 border-b border-subtle px-gutter">
        <span className="text-h3 text-fg-strong">Codec Studio</span>
        <span className="text-body-sm font-semibold text-status-info-fg">Platform admin</span>
        <div className="flex-1" />
        {user ? (
          <AvatarMenu
            user={user}
            links={[{ label: "Security", href: "/settings/security" }]}
            onSignOut={() => void signOut()}
          />
        ) : null}
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav aria-label="Platform sections" className="shrink-0 px-gutter py-2 md:w-52 md:pr-0">
          <ul className="flex gap-1 md:flex-col">
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <Link
                  href={section.href}
                  aria-current="page"
                  className={cn(
                    "group/ic flex min-h-11 items-center gap-2 border-b-2 border-accent-text px-2 text-body-sm font-semibold text-fg-strong",
                    "md:border-b-0 md:border-l-2",
                  )}
                >
                  <CodecIcon name={section.id} />
                  {section.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <main id={MAIN_ID} tabIndex={-1} className="min-w-0 flex-1 px-gutter py-2 pb-6 -outline-offset-2">{children}</main>
      </div>
    </div>
    </TooltipProvider>
  );
}
