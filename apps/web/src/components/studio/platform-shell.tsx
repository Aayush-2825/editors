"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2Icon, HomeIcon, ShieldCheckIcon } from "lucide-react";
import { StudioShell, toast, type StudioNavItem, type StudioUserInfo } from "@repo/ui";
import { authClient } from "@/lib/auth-client";

const NAV: StudioNavItem[] = [
  { id: "overview", label: "Studios", shortLabel: "Studios", href: "/", icon: HomeIcon },
  { id: "admin", label: "Admin", shortLabel: "Admin", href: "/admin", icon: Building2Icon, active: true },
  {
    id: "security",
    label: "Security",
    shortLabel: "Security",
    href: "/settings/security",
    icon: ShieldCheckIcon,
    section: "utility",
  },
];

/**
 * The shell of the platform console (D17). Unlike `AppStudioFrame` it has no
 * workspace search, switcher, chat or notifications: each of those calls a
 * tenant route.
 */
export function PlatformShell({
  user,
  headerActions,
  children,
}: {
  user: StudioUserInfo | null;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const router = useRouter();

  const signOut = async () => {
    try {
      await authClient.signOut();
      toast.success("Signed out.");
      router.push("/sign-in");
      router.refresh();
    } catch {
      toast.error("Could not sign out. Try again.");
    }
  };

  return (
    <StudioShell
      workspaceName="Control Plane"
      navItems={NAV}
      breadcrumbs={[{ label: "Platform Admin" }, { label: "Agency Workspaces" }]}
      user={user}
      headerActions={headerActions}
      onSignOut={user ? () => void signOut() : undefined}
      onNavigateSecurity={user ? () => router.push("/settings/security") : undefined}
      renderLink={({ href, className, children: linkChildren, ...rest }) => (
        <Link href={href} className={className} {...rest}>
          {linkChildren}
        </Link>
      )}
    >
      {children}
    </StudioShell>
  );
}
