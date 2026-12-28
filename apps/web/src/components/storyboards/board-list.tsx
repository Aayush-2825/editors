"use client";

/** `/projects/:projectId/storyboards`: the project's boards. */
import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { STORYBOARD_ASPECT_RATIOS, type StoryboardAspectRatio } from "@repo/shared";
import { useWorkspaceSession } from "@/components/providers";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Row, RowList } from "@/components/ui/row-list";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { REVIEW_STATUS } from "@/lib/review-status";
import { boardApi } from "@/lib/storyboard-api";
import { fetchAll } from "@/lib/use-cursor-list";

export function BoardList() {
  const projectId = decodeURIComponent(useParams<{ projectId: string }>()?.projectId ?? "");
  const router = useRouter();
  const workspace = useWorkspaceSession()?.currentWorkspace;
  const [shown, setShown] = React.useState<"current" | "archived">("current");
  const [creating, setCreating] = React.useState(false);
  const project = useQuery({ queryKey: ["project", projectId], queryFn: () => api.getProject(projectId) });
  const boards = useQuery({
    queryKey: ["storyboards", projectId, shown],
    queryFn: async () => {
      const { items, first } = await fetchAll(
        (page) => boardApi.list(projectId, shown === "archived", page),
        (page) => page.storyboards,
      );
      return { items, mayCreate: first._perm.actions.includes("create_storyboard") };
    },
  });
  const name = project.data?.project.name ?? "Project";

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={workspace?.workspace.name ?? "Codec Studio"}
      workspaceStatus={workspace?.workspace.status}
      breadcrumbs={[{ label: name, href: `/projects/${encodeURIComponent(projectId)}` }, { label: "Storyboards" }]}
      pageTitle="Storyboards"
      user={workspace?.actor ? { name: workspace.actor.name, email: workspace.actor.email, role: workspace.actor.role ?? undefined } : undefined}
    >
      <div className="flex flex-col gap-4">
        <PageHeader
          flat
          title="Storyboards"
          tools={
            boards.data?.mayCreate ? (
              <Button flat variant="primary" onClick={() => setCreating(true)}>
                New storyboard
              </Button>
            ) : null
          }
        />
        <SegmentedControl
          aria-label="Which boards"
          className="self-start"
          options={[
            { value: "current", label: "Current" },
            { value: "archived", label: "Archived" },
          ]}
          value={shown}
          onChange={setShown}
        />
        {boards.error ? (
          <ErrorState flat message={errorCopy(boards.error, "Could not load the boards.")} onRetry={() => void boards.refetch()} />
        ) : !boards.data ? (
          <SkeletonRows />
        ) : boards.data.items.length === 0 ? (
          <p className="text-body-sm text-fg-muted">{shown === "archived" ? "Nothing is archived." : "No storyboards yet."}</p>
        ) : (
          <RowList aria-label="Storyboards">
            {boards.data.items.map((board) => (
              <Row key={board.id} title={board.title} href={`/storyboards/${encodeURIComponent(board.id)}`} meta={`${REVIEW_STATUS[board.status].label} · ${board.aspectRatio}`} />
            ))}
          </RowList>
        )}
      </div>
      {creating ? <NewBoard projectId={projectId} onClose={() => setCreating(false)} onMade={(id) => router.push(`/storyboards/${encodeURIComponent(id)}`)} /> : null}
    </AppStudioFrame>
  );
}

function NewBoard({ projectId, onMade, onClose }: { projectId: string; onMade: (id: string) => void; onClose: () => void }) {
  const [title, setTitle] = React.useState("");
  const [aspectRatio, setRatio] = React.useState<StoryboardAspectRatio>("16:9");
  return (
    <FormDialog
      title="New storyboard"
      submitLabel="Create board"
      ready={title.trim() !== ""}
      failure="The board could not be made."
      onClose={onClose}
      onSubmit={async () => onMade((await boardApi.create(projectId, { title: title.trim(), aspectRatio })).storyboard.id)}
    >
      <Field label="Title">{(id) => <Input flat id={id} value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />}</Field>
      <Field label="Shape of a frame">
        {(id) => (
          <Select id={id} value={aspectRatio} onChange={(event) => setRatio(event.target.value as StoryboardAspectRatio)}>
            {STORYBOARD_ASPECT_RATIOS.map((ratio) => (
              <option key={ratio} value={ratio}>
                {ratio}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </FormDialog>
  );
}
