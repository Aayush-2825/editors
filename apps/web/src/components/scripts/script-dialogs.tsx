"use client";

import { SCRIPT_HOOK_LENGTH, SCRIPT_MAX_DURATION_SECONDS, SCRIPT_PLATFORM_LENGTH } from "@repo/shared";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { ScriptProductionStatus, ScriptVisibility, UpdateScriptInput } from "@repo/shared";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import type { ScriptDetail } from "@/lib/script-wire";
import { SCRIPT_TEMPLATES } from "@/lib/script-templates";
import { fetchAll, fetchAllProjects, PROJECTS_CUT } from "@/lib/use-cursor-list";
import { useFieldErrors } from "@/lib/use-field-errors";
import { useIntent } from "@/lib/use-intent";

export const SCRIPT_STATUS_LABEL: Record<ScriptProductionStatus, string> = {
  idea: "Idea",
  drafted: "Drafted",
  approved: "Approved",
  shot: "Shot",
  edited: "Edited",
};

export const VISIBILITY_LABEL: Record<ScriptVisibility, string> = {
  workspace: "Everyone on the team",
  project: "The project's people",
  restricted: "Chosen people",
};

const SELECT = "min-h-control-flat w-full rounded-control border border-control bg-inset px-2 text-base sm:text-body-sm pointer-coarse:min-h-11";

export function PublishDialog({
  unsaved,
  onPublish,
  onClose,
}: {
  /** The live server has not got what was typed last. */
  unsaved: boolean;
  onPublish: (label: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [label, setLabel] = React.useState("");
  return (
    <FormDialog
      title="Publish a version"
      description="A version is a fixed copy of the draft, which can be reviewed and shown to the client."
      submitLabel="Publish"
      ready={label.trim().length > 0}
      disabledReason={unsaved ? "Wait until the script is connected." : undefined}
      failure="The version could not be published."
      onClose={onClose}
      onSubmit={() => onPublish(label.trim())}
    >
      <Field label="Name">{(id) => <Input flat id={id} maxLength={120} value={label} onChange={(event) => setLabel(event.target.value)} />}</Field>
    </FormDialog>
  );
}

export function DetailsDialog({
  script,
  refresh,
  onClose,
}: {
  script: ScriptDetail["script"];
  refresh: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [title, setTitle] = React.useState(script.title);
  const [projectId, setProjectId] = React.useState(script.projectId ?? "");
  const [visibility, setVisibility] = React.useState(script.visibility);
  const [hook, setHook] = React.useState(script.hook ?? "");
  const [platform, setPlatform] = React.useState(script.targetPlatform ?? "");
  const [seconds, setSeconds] = React.useState(script.targetDurationSeconds === null ? "" : String(script.targetDurationSeconds));
  const projects = useQuery({
    queryKey: ["projects", "picker"],
    queryFn: async () =>
      (
        await fetchAll(
          (page) => api.listProjects(undefined, page),
          (page) => page.projects,
        )
      ).items,
  });
  const length = seconds.trim() === "" ? null : Number(seconds);
  const { errors, check } = useFieldErrors({
    title: title.trim() ? null : "Give the script a title.",
    seconds: length === null || (Number.isInteger(length) && length > 0 && length <= SCRIPT_MAX_DURATION_SECONDS) ? null : "Use whole seconds, above zero.",
    visibility: visibility === "project" && !projectId ? "Choose a project, or let the team see it." : null,
  });

  return (
    <FormDialog
      title="Script details"
      submitLabel="Save"
      check={check}
      failure="The details could not be saved."
      onClose={onClose}
      onSubmit={async () => {
        const next = {
          title: title.trim(),
          projectId: projectId || null,
          visibility,
          hook: hook.trim() || null,
          targetPlatform: platform.trim() || null,
          targetDurationSeconds: length,
        };
        // Only what was changed: a right that is missing for one field must not stop the others.
        const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => script[key as keyof typeof next] !== value)) as UpdateScriptInput;
        if (Object.keys(changed).length === 0) return;
        try {
          await api.updateScript(script.id, { ...changed, expectedRowVersion: script.rowVersion });
        } finally {
          await refresh().catch(() => undefined);
        }
      }}
    >
      <Field label="Title" error={errors.title}>
        {(id, invalid) => <Input flat id={id} {...invalid} maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} />}
      </Field>
      <Field label="Project">
        {(id) => (
          <select id={id} className={SELECT} value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            <option value="">No project</option>
            {script.projectId && !projects.data?.some((project) => project.id === script.projectId) ? (
              <option value={script.projectId}>This project</option>
            ) : null}
            {projects.data?.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Who can open it" error={errors.visibility}>
        {(id, invalid) => (
          <select id={id} {...invalid} className={SELECT} value={visibility} onChange={(event) => setVisibility(event.target.value as ScriptVisibility)}>
            {(["workspace", "project", ...(script.visibility === "restricted" ? (["restricted"] as const) : [])] as const).map((value) => (
              <option key={value} value={value}>
                {VISIBILITY_LABEL[value]}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Hook (optional)">{(id) => <Input flat id={id} maxLength={SCRIPT_HOOK_LENGTH} value={hook} onChange={(event) => setHook(event.target.value)} />}</Field>
      <Field label="Platform (optional)">
        {(id) => <Input flat id={id} maxLength={SCRIPT_PLATFORM_LENGTH} value={platform} onChange={(event) => setPlatform(event.target.value)} />}
      </Field>
      <Field label="Target length in seconds (optional)" error={errors.seconds}>
        {(id, invalid) => <Input flat id={id} {...invalid} inputMode="numeric" value={seconds} onChange={(event) => setSeconds(event.target.value)} />}
      </Field>
    </FormDialog>
  );
}

export function ConvertDialog({
  script,
  sectionTitles,
  onClose,
}: {
  script: ScriptDetail["script"];
  sectionTitles: string[];
  onClose: () => void;
}) {
  const { push } = useToast();
  const router = useRouter();
  const intent = useIntent();
  const [name, setName] = React.useState(script.title);

  return (
    <FormDialog
      title="Make a project from this script"
      description={
        sectionTitles.length > 0
          ? "Each section becomes a task. A client who can see the project can read task titles."
          : "A project is made with this script's name."
      }
      submitLabel="Make the project"
      ready={name.trim().length > 0}
      failure="The project could not be made."
      onClose={onClose}
      onSubmit={async () => {
        const { project } = await intent(
          { projectName: name.trim(), ...(sectionTitles.length > 0 ? { sectionTitles } : {}) },
          (body, key) => api.convertScriptToProject(script.id, { ...body, idempotencyKey: key }),
        );
        push({ message: `${project.name} is made.`, tone: "success" });
        router.push(`/projects/${encodeURIComponent(project.id)}`);
      }}
    >
      <Field label="Project name">{(id) => <Input flat id={id} maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />}</Field>
      {sectionTitles.length > 0 ? (
        <ul aria-label="Tasks that will be made" className="flex max-h-40 flex-col overflow-y-auto text-body-sm text-fg-secondary">
          {sectionTitles.map((title, at) => (
            <li key={at}>{title}</li>
          ))}
        </ul>
      ) : null}
    </FormDialog>
  );
}

/** A new script; from a project's page it starts in that project. */
export function NewScriptDialog({ onClose, initialProjectId = "" }: { onClose: () => void; initialProjectId?: string }) {
  const router = useRouter();
  const [title, setTitle] = React.useState("");
  const [projectId, setProjectId] = React.useState(initialProjectId);
  const [template, setTemplate] = React.useState("");
  const projects = useQuery({ queryKey: ["projects", "all"], queryFn: () => fetchAllProjects() });

  return (
    <FormDialog
      title="New script"
      submitLabel="Create script"
      ready={title.trim().length > 0}
      failure="The script could not be created."
      onClose={onClose}
      onSubmit={async () => {
        const { script } = await api.createScript({ title: title.trim(), ...(projectId ? { projectId, visibility: "project" } : {}) });
        router.push(`/scripts/${encodeURIComponent(script.id)}${template ? `?template=${template}` : ""}`);
      }}
    >
      <Field label="Title">{(id) => <Input flat id={id} maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} />}</Field>
      <Field label="Start from">
        {(id) => (
          <select id={id} className={SELECT} value={template} onChange={(event) => setTemplate(event.target.value)}>
            <option value="">A blank page</option>
            {SCRIPT_TEMPLATES.map((row) => (
              <option key={row.id} value={row.id}>
                {row.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Project (optional)">
        {(id) => (
          <select id={id} className={SELECT} value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            <option value="">No project</option>
            {projects.data?.items.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      {projects.data?.truncated ? <p className="text-caption text-fg-muted">{PROJECTS_CUT}</p> : null}
    </FormDialog>
  );
}
