"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { parseAsString, useQueryStates } from "nuqs";
import { flatButtonVariants } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import { hasActiveSession } from "@/lib/auth-client";
import { isApproved, type PortalVideo } from "@/lib/portal";
import { fetchAll, PICKER_CAP } from "@/lib/use-cursor-list";
import { useCopy } from "@/lib/use-copy";
import { PortalCanvasLink } from "@/components/canvas-outside/portal-canvas";
import { FinalFiles } from "./final-files";
import { PortalBoards } from "./portal-boards";
import { PortalScripts } from "./portal-scripts";
import { ProjectsView } from "./projects-view";
import { WaitingForYou } from "./waiting-for-you";
import { CodecArt } from "@/components/icons/codec-art";

/**
 * Every page of the portal: what is waiting and the progress of a project are worked
 * out from all the videos, so none may be left on a later page.
 */
async function readPortal() {
  if (!(await hasActiveSession())) return null;
  const [{ items, truncated }, tree] = await Promise.all([
    fetchAll(
      (page) => api.getPortalContext(undefined, page),
      (page) =>
        page.deliverables.map(
          (deliverable): PortalVideo => ({
            id: deliverable.id,
            deliverable,
            version: page.versions.find((version) => version.id === deliverable.currentVersion?.id),
          }),
        ),
    ),
    api.getPortalHierarchy(),
  ]);
  return { videos: items, truncated, tree };
}

export function PortalHome() {
  const { errorCopy } = useCopy();
  const [place, setPlace] = useQueryStates(
    { folder: parseAsString, project: parseAsString },
    // Back on a phone leaves the folder, not the portal.
    { history: "push" },
  );
  const { data, error, refetch } = useQuery({ queryKey: ["portal", "home"], queryFn: readPortal, staleTime: 0 });

  if (data === null) {
    return (
      <div className="flex flex-col items-start gap-4 py-6">
        <CodecArt name="emblem-welcome" />
        <h1 className="text-h2 text-fg-strong">Sign in to see your videos</h1>
        <p className="text-fg-secondary">Use the address the studio invited you with.</p>
        <Link href="/sign-in?redirect=/portal" className={flatButtonVariants({ variant: "primary" })}>
          Sign in
        </Link>
      </div>
    );
  }
  if (error && !data) {
    return <ErrorState flat message={errorCopy(error, "Your videos could not be loaded.")} onRetry={() => void refetch()} />;
  }
  if (!data) return <SkeletonRows />;

  const { videos, truncated, tree } = data;
  const projectName = (id: string) => tree.projects.find((project) => project.id === id)?.name ?? "Project";
  const isHome = place.folder === null && place.project === null;
  const approved = videos.filter(isApproved);
  return (
    <div className="flex flex-col gap-8">
      {isHome ? <WaitingForYou videos={videos} projectName={projectName} /> : null}
      <ProjectsView tree={tree} videos={videos} place={place} onOpen={(next) => void setPlace(next)} />
      {place.project !== null && tree.projects.some(({ id }) => id === place.project) ? <PortalCanvasLink key={place.project} projectId={place.project} /> : null}
      {isHome ? <PortalScripts /> : null}
      {isHome ? <PortalBoards /> : null}
      {isHome ? (
        <FinalFiles
          deliverables={approved.map(({ deliverable }) => deliverable)}
          versions={approved.flatMap(({ version }) => version ?? [])}
          projectName={projectName}
        />
      ) : null}
      {truncated ? (
        <p className="text-body text-fg-secondary">
          {`Only the ${PICKER_CAP} most recently updated videos are shown, and progress counts only those.`}
        </p>
      ) : null}
    </div>
  );
}
