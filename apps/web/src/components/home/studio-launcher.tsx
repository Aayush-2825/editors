"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Building2Icon } from "lucide-react";
import type { WorkspaceStatus } from "@repo/shared";
import { WORKSPACE_STATUS } from "@/components/platform/status";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  EmptyState,
  ErrorState,
  flatButtonVariants,
  PageHeader,
  Row,
  RowList,
  SkeletonRows,
  StatusLabel,
} from "@/components/ui";
import { api } from "@/lib/api-client";
import { plural } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { errorCopy } from "@/lib/reason-copy";
import { roleLabel } from "@/lib/role-label";
import { buildWorkspaceOrigin } from "@/lib/tenant";

interface Studio {
  id: string;
  name: string;
  slug: string;
  status: WorkspaceStatus;
  note: string;
}

/** Every studio for a platform admin, and for anybody else the ones they are in. */
async function readStudios(): Promise<{ isPlatformAdmin: boolean; studios: Studio[] }> {
  const { user, memberships } = await api.getMe();
  const { isPlatformAdmin } = user;
  const all = isPlatformAdmin ? (await api.listPlatformWorkspaces()).workspaces : [];
  if (all.length > 0) {
    return {
      isPlatformAdmin,
      studios: all.map(({ id, name, slug, status, memberCount }) => ({ id, name, slug, status, note: plural(memberCount, "member") })),
    };
  }
  return {
    isPlatformAdmin,
    studios: memberships.map((member) => ({
      id: member.id,
      name: member.workspaceName,
      slug: member.workspaceSlug,
      status: member.workspaceStatus,
      note: roleLabel(member.role),
    })),
  };
}

/** A studio is on a domain of its own, so the session is handed to it. Its Home sends a client on to the portal. */
async function openStudio(slug: string) {
  const origin = buildWorkspaceOrigin(slug, window.location.origin);
  const url = await api.createAuthHandoff(slug, "/").then(
    ({ token }) => `${origin}/api/v1/auth/handoff/consume?token=${encodeURIComponent(token)}`,
    // Its own sign-in asks for them then.
    () => `${origin}/`,
  );
  window.location.assign(url);
}

/** The root domain for somebody signed in: which studio to open. */
export function StudioLauncher() {
  const list = useQuery({ queryKey: ["studios"], queryFn: readStudios, staleTime: 0 });
  const isPlatformAdmin = list.data?.isPlatformAdmin ?? false;
  return (
    <AppStudioFrame mode="control-plane" workspaceName="Codec Studio" breadcrumbs={[{ label: "Studios" }]} pageTitle="Studios">
      <div className="flex min-w-0 flex-col gap-6 pt-4">
        <PageHeader flat title="Studios" primaryAction={isPlatformAdmin ? { label: "Platform admin", href: "/admin" } : undefined} />
        {list.data ? (
          list.data.studios.length === 0 ? (
            <EmptyState
              flat
              icon={<Building2Icon strokeWidth={ICON_STROKE} />}
              message={isPlatformAdmin ? "There is no studio yet." : "You are in no studio yet."}
              action={
                isPlatformAdmin ? undefined : (
                  <Link href="/accept-invite" className={flatButtonVariants({ variant: "secondary" })}>
                    Accept an invitation
                  </Link>
                )
              }
            />
          ) : (
            <RowList aria-label="Studios">
              {list.data.studios.map(({ id, name, slug, status, note }) => (
                <Row
                  key={id}
                  onSelect={() => void openStudio(slug)}
                  title={
                    <span className="flex min-w-0 flex-col py-2">
                      <span className="truncate font-semibold text-fg-strong">{name}</span>
                      <span className="truncate text-caption text-fg-secondary">{note}</span>
                    </span>
                  }
                  meta={<StatusLabel {...WORKSPACE_STATUS[status]} />}
                />
              ))}
            </RowList>
          )
        ) : list.error ? (
          <ErrorState flat message={errorCopy(list.error, "Could not load your studios.")} onRetry={() => void list.refetch()} />
        ) : (
          <SkeletonRows />
        )}
      </div>
    </AppStudioFrame>
  );
}
