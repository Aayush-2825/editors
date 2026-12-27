"use client";

/**
 * What the blocks of a script point at, as this person may see it now (the one resolver).
 * A block holds ids alone, and one that is not available shows nothing else.
 */
import * as React from "react";
import { keepPreviousData, useQueries } from "@tanstack/react-query";
import { REFERENCES_LIMIT, scriptReferences, type Reference, type ResolvedReference, type ScriptBlock } from "@repo/shared";
import { api } from "@/lib/api-client";
import { fileIdsOf } from "@/lib/script-doc";

const keyOf = ({ kind, id, versionId }: Reference) => `${kind}:${id}:${versionId ?? ""}`;

/** Each thing once, cards and the footage of shots alike, in a settled order. */
export function referencesIn(blocks: readonly ScriptBlock[]): Reference[] {
  const found = new Map<string, Reference>();
  const add = (reference: Reference) => found.set(keyOf(reference), reference);
  for (const { kind, id, versionId } of scriptReferences(blocks)) add({ kind, id, ...(versionId ? { versionId } : {}) });
  const walk = (list: readonly ScriptBlock[]) => {
    for (const block of list) {
      if (block.type === "shotBlock") for (const id of fileIdsOf(block.props.projectFileIds)) add({ kind: "project_file", id });
      walk(block.children);
    }
  };
  walk(blocks);
  return [...found.values()].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

/** Undefined while it is being asked, or could not be. */
export type Resolve = (reference: Reference) => ResolvedReference | undefined;

const ReferencesContext = React.createContext<Resolve>(() => undefined);
export const useResolve = () => React.useContext(ReferencesContext);

/** For one that could not be looked up: how to ask again. */
const RetryContext = React.createContext<(reference: Reference) => (() => void) | undefined>(() => undefined);
export const useRetry = () => React.useContext(RetryContext);

export function ReferencesProvider({ blocks, children }: { blocks: readonly ScriptBlock[]; children: React.ReactNode }) {
  const references = referencesIn(blocks);
  const batches: Reference[][] = [];
  for (let at = 0; at < references.length; at += REFERENCES_LIMIT) batches.push(references.slice(at, at + REFERENCES_LIMIT));
  const answers = useQueries({
    queries: batches.map((refs) => ({
      queryKey: ["script-references", refs.map(keyOf)],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.resolveReferences(refs, signal),
      // A card shows what may be seen now, and its poster's address runs out.
      staleTime: 5 * 60_000,
      refetchInterval: 10 * 60_000,
      placeholderData: keepPreviousData,
    })),
  });
  const known = new Map<string, ResolvedReference>();
  const failed = new Map<string, () => void>();
  answers.forEach((answer, at) => {
    answer.data?.items.forEach((item, n) => {
      const reference = batches[at]?.[n];
      if (reference) known.set(keyOf(reference), item);
    });
    if (answer.isError) for (const reference of batches[at] ?? []) failed.set(keyOf(reference), () => void answer.refetch());
  });
  return (
    <RetryContext value={(reference) => failed.get(keyOf(reference))}>
      <ReferencesContext value={(reference) => known.get(keyOf(reference))}>{children}</ReferencesContext>
    </RetryContext>
  );
}
