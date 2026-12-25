"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { ErrorState, PageHeader, SkeletonRows } from "@/components/ui";
import { api, type Perm, type WorkspaceCurrentResponse } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import type { HomeData, HomeWidget } from "@/lib/home-wire";
import { offers } from "@/lib/perm";
import { errorCopy } from "@/lib/reason-copy";
import { useStudioOnly } from "@/lib/use-studio-only";
import {
  ClipsNeedingRevision,
  DueThisWeek,
  KpiSummary,
  MyEarnings,
  MyTasks,
  NeedsAttention,
  StorageMeter,
  TeamWidget,
} from "./home-widgets";
import { ReviewWaiting } from "./review-waiting";
import { UploadCadence } from "./upload-cadence";

type WidgetType = keyof HomeData;

interface Widget<T extends WidgetType> {
  show: React.ComponentType<{ data: HomeData[T] }>;
  /** The server leaves these out for who may not see them; here they are left out once more. */
  needs?: string;
  /** And who may do this has no such widget: earnings are of who makes the videos, not of who runs the team. */
  notWith?: string;
}

const WIDGETS: { [T in WidgetType]: Widget<T> } = {
  needs_attention: { show: NeedsAttention },
  kpi_summary: { show: KpiSummary },
  team_table: { show: TeamWidget },
  clips_needing_revision: { show: ClipsNeedingRevision },
  due_this_week: { show: DueThisWeek },
  my_tasks: { show: MyTasks },
  upload_cadence: { show: UploadCadence },
  my_earnings: { show: MyEarnings, needs: "view_payouts", notWith: "view_team_workload" },
  storage_meter: { show: StorageMeter, needs: "view_billing" },
};
/** The review queue has its own request, so Home says after which widget it comes. */
const REVIEW_AFTER: Partial<Record<WidgetType, { size: HomeWidget["size"]; isMine: boolean }>> = {
  kpi_summary: { size: "full", isMine: false },
  due_this_week: { size: "half", isMine: true },
};

const isShown = ({ type }: HomeWidget, perm: Perm | undefined) => {
  if (!Object.hasOwn(WIDGETS, type)) return false;
  const { needs, notWith } = WIDGETS[type];
  return (needs === undefined || offers(perm, needs)) && !(notWith && offers(perm, notWith));
};

export function StudioHome() {
  const queryClient = useQueryClient();
  const { workspace, isKnown, isStudio } = useStudioOnly();
  if (isKnown && !isStudio) return null;
  return (
    <AppStudioFrame mode="tenant" workspaceName="Studio" breadcrumbs={[{ label: "Home" }]} pageTitle="Home">
      <div className="flex min-w-0 flex-col gap-6 pt-4">
        <PageHeader flat title="Home" />
        {workspace ? (
          <Widgets workspace={workspace} />
        ) : isKnown ? (
          <ErrorState
            flat
            message="Could not load Home."
            onRetry={() => void queryClient.invalidateQueries({ queryKey: ["workspace-current"] })}
          />
        ) : (
          <SkeletonRows />
        )}
      </div>
    </AppStudioFrame>
  );
}

function Widgets({ workspace }: { workspace: WorkspaceCurrentResponse }) {
  const home = useQuery({ queryKey: ["home"], queryFn: ({ signal }) => api.getHome(signal), staleTime: 0 });
  if (!home.data) {
    return home.error ? (
      <ErrorState flat message={errorCopy(home.error, "Could not load Home.")} onRetry={() => void home.refetch()} />
    ) : (
      <SkeletonRows />
    );
  }
  const cells = home.data.widgets
    .filter((widget) => isShown(widget, workspace._perm))
    .flatMap((widget) => {
      const review = REVIEW_AFTER[widget.type];
      return [
        { key: widget.type as string, size: widget.size, block: <Shown {...widget} /> },
        ...(review ? [{ key: "review", size: review.size, block: <ReviewWaiting isMine={review.isMine} /> }] : []),
      ];
    });
  const sizes = filledRows(cells.map(({ size }) => size));
  return (
    <div className="grid min-w-0 gap-x-12 gap-y-8 lg:grid-cols-2">
      {cells.map(({ key, block }, index) => (
        <div key={key} className={cn("min-w-0 border-t border-subtle pt-4", sizes[index] === "full" && "lg:col-span-2")}>
          {block}
        </div>
      ))}
    </div>
  );
}

/** Two halves share a row; a half with nothing beside it takes the whole of its row. */
function filledRows(sizes: readonly HomeWidget["size"][]) {
  const filled: HomeWidget["size"][] = [];
  while (filled.length < sizes.length) {
    const at = filled.length;
    if (sizes[at] === "half" && sizes[at + 1] === "half") filled.push("half", "half");
    else filled.push("full");
  }
  return filled;
}

function Shown({ type, data }: HomeWidget) {
  // The entry is of the same type as its data, which the compiler cannot follow through the lookup.
  const Show = WIDGETS[type].show as React.ComponentType<{ data: typeof data }>;
  return <Show data={data} />;
}
