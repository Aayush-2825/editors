"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { Button, SkeletonRows } from "@/components/ui";
import { readPicked } from "@/lib/folder-drop";
import { offers } from "@/lib/perm";
import { pickFiles } from "@/lib/pick-files";
import { EditedSection } from "./edited-section";
import { NewVideoDialog } from "./new-video-dialog";
import { ProjectFrame, type ProjectContext } from "./project-frame";
import { RawSection } from "./raw-section";
import { ScriptBridgeProvider } from "./script-bridge";
import { ScriptSection } from "./script-section";
import { useEditedUrl } from "./use-edited";
import { useVideoUpload } from "./use-video-upload";
import { PlusIcon, UploadIcon } from "lucide-react";
import { ICON_STROKE } from "@/lib/icon-stroke";

/** With the board and its library, only for who opens it. */
const ProjectCanvas = dynamic(() => import("@/components/project-canvas/project-canvas"), { loading: () => <SkeletonRows /> });
const VIEW = parseAsStringLiteral(["normal", "canvas"] as const).withDefault("normal");

/**
 * `/projects/[projectId]`: the project's header over one scrolling page, whose sections the server
 * names. `?tab=canvas` is the other view, for who the server gives it to.
 */
export function ProjectPage({ projectId }: { projectId: string }) {
  const [tab, setTab] = useQueryState("tab", VIEW);
  const [planning, setPlanning] = React.useState(false);

  return (
    <ProjectFrame
      projectId={projectId}
      view={tab}
      onView={(next) => void setTab(next === "canvas" ? "canvas" : null)}
      primary={(context) => <AddVideo projectId={projectId} context={context} onNew={() => setPlanning(true)} />}
    >
      {({ data, limited, openPanel }) => {
        const { sections, tabs, canManageShares } = data;
        const perm = data.project._perm;
        return (
          <>
            {tab === "canvas" && tabs.includes("canvas") ? (
              <ProjectCanvas projectId={projectId} />
            ) : (
              <ScriptBridgeProvider projectId={projectId} enabled={sections.includes("script")}>
                <div className="flex flex-col gap-6">
                  {sections.includes("edited") ? <EditedSection projectId={projectId} perm={perm} canShare={canManageShares} onOpenPanel={openPanel} /> : null}
                  {sections.includes("raw") ? <RawSection projectId={projectId} perm={perm} limited={limited} /> : null}
                  {sections.includes("script") ? <ScriptSection projectId={projectId} /> : null}
                </div>
              </ScriptBridgeProvider>
            )}
            {planning ? <NewVideoDialog projectId={projectId} perm={perm} onClose={() => setPlanning(false)} /> : null}
          </>
        );
      }}
    </ProjectFrame>
  );
}

/** `New video` for who may plan one; `Upload` for who may only add the file; nothing for anyone else. */
function AddVideo({ projectId, context, onNew }: { projectId: string; context: ProjectContext; onNew: () => void }) {
  const perm = context.data.project._perm;
  const [{ group }] = useEditedUrl();
  const upload = useVideoUpload(projectId, perm, group);
  if (offers(perm, "create_task")) {
    return (
      <Button flat variant="primary" onClick={onNew} disabledReason={context.readOnly("create_task")}>
        <PlusIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4" />
        New video
      </Button>
    );
  }
  if (!offers(perm, "upload")) return null;
  return (
    <Button
      flat
      variant="primary"
      onClick={() => pickFiles({ accept: "video/*", multiple: true }, (files) => upload(readPicked(files)))}
      disabledReason={context.readOnly("upload")}
    >
      <UploadIcon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-4" />
      Upload
    </Button>
  );
}
