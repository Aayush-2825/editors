"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import type { ReviewerCandidate, ReviewStageValue } from "@repo/shared";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldError } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { SkeletonRows } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/ui/error-state";
import { api, type ReviewedPath } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { roleLabel } from "@/lib/role-label";

const KIND = { team: "Team", client: "Client" } as const;

export interface PickedPerson {
  id: string;
  name: string;
  kind: ReviewerCandidate["kind"] | "guest";
  /** After the name: a role, or what they have said already. */
  detail?: string;
  /** Stays chosen, whatever is pressed. */
  fixed?: boolean;
}

/** Who may be asked at this stage. Names and roles only: the server sends no address. */
export function useCandidates(versionId: string, stage: ReviewStageValue, of?: ReviewedPath) {
  return useQuery({
    queryKey: ["reviewer-candidates", versionId, stage],
    queryFn: async () => (await (of ? api.listReviewerCandidates(versionId, stage, of) : api.listReviewerCandidates(versionId, stage))).candidates,
    // People come and go in the project's settings.
    staleTime: 0,
  });
}

export const asPerson = ({ userId, name, role, kind }: ReviewerCandidate): PickedPerson => ({
  id: userId,
  name,
  kind,
  detail: kind === "team" ? roleLabel(role) : undefined,
});

/** People with a tick each, and a field that narrows them down. */
export function PeoplePicker({
  label,
  people,
  chosen,
  onChange,
  error,
  onRetry,
  empty,
  problem,
}: {
  label: string;
  /** Undefined until they are known. */
  people: readonly PickedPerson[] | undefined;
  chosen: ReadonlySet<string>;
  onChange: (chosen: ReadonlySet<string>) => void;
  error?: unknown;
  onRetry?: () => void;
  empty: string;
  /** Why this choice was refused, from fixed copy. */
  problem?: string | null;
}) {
  const id = React.useId();
  const [words, setWords] = React.useState("");
  const needle = words.trim().toLowerCase();
  const shown = people?.filter(({ name }) => name.toLowerCase().includes(needle));
  return (
    <fieldset
      className="flex min-w-0 flex-col gap-2"
      data-refused={problem ? "" : undefined}
      aria-describedby={problem ? `${id}error` : undefined}
    >
      <legend className="mb-1 text-body-sm font-semibold text-fg-primary">{label}</legend>
      {people === undefined ? (
        error ? (
          <ErrorState flat message={errorCopy(error, "The people could not be loaded.")} onRetry={onRetry} />
        ) : (
          <SkeletonRows rows={3} />
        )
      ) : people.length === 0 ? (
        <p className="text-body-sm text-fg-secondary">{empty}</p>
      ) : (
        <>
          <Input
            flat
            type="search"
            aria-label="Search people"
            placeholder="Search people"
            autoComplete="off"
            value={words}
            onChange={(event) => setWords(event.target.value)}
            onKeyDown={(event) => {
              // Looking for someone is not sending the form.
              if (event.key === "Enter") event.preventDefault();
            }}
          />
          <ul className="max-h-60 divide-y divide-subtle overflow-y-auto">
            {shown!.map((person) => (
              <li key={person.id}>
                <label
                  htmlFor={`${id}${person.id}`}
                  className="flex min-h-row-flat items-center gap-3 px-2 text-body-sm hover:bg-raised pointer-coarse:min-h-11"
                >
                  <Checkbox
                    id={`${id}${person.id}`}
                    checked={chosen.has(person.id)}
                    disabled={person.fixed}
                    onCheckedChange={(checked) => {
                      const next = new Set(chosen);
                      if (checked === true) next.add(person.id);
                      else next.delete(person.id);
                      onChange(next);
                    }}
                  />
                  <span className="min-w-0 flex-1 truncate text-fg-primary">{person.name}</span>
                  <span className="shrink-0 text-caption text-fg-secondary">
                    {[person.detail, person.kind === "guest" ? "Guest" : KIND[person.kind]].filter(Boolean).join(" · ")}
                  </span>
                </label>
              </li>
            ))}
            {shown!.length === 0 ? <li className="py-2 text-body-sm text-fg-secondary">Nobody by that name.</li> : null}
          </ul>
        </>
      )}
      {problem ? <FieldError id={`${id}error`}>{problem}</FieldError> : null}
    </fieldset>
  );
}
