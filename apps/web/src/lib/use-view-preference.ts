"use client";

/**
 * What a person chose of a list, kept by the server for them alone, in every workspace apart,
 * and also while a workspace is read-only. Choices only: never the id or the name of a thing.
 */
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ViewPreferenceScope } from "@repo/shared";
import { useToast } from "@/components/ui/toast";
import { apiRequest } from "@/lib/api-client";

interface Cards {
  lens?: "grid" | "list";
  sort?: string;
  cardSize?: "small" | "medium" | "large";
  showDetails?: boolean;
}

/** As `viewPreferenceSchemas` in `@repo/shared`, which the server refuses anything else by. */
export interface ViewPreferences {
  clients: Cards;
  containers: Cards;
  edited: Cards;
  raw: Cards;
  shares: Cards;
  tasks: { lens?: "board" | "list"; sort?: string; showDetails?: boolean };
  tree: { collapsed?: boolean };
}

const pathOf = (scope: ViewPreferenceScope) => `/api/v1/workspace/me/view-preferences/${scope}`;

/** `prefs` is empty until `isReady`, and stays so when what was saved cannot be read. */
export function useViewPreference<S extends ViewPreferenceScope>(scope: S, { enabled = true }: { enabled?: boolean } = {}) {
  type Prefs = ViewPreferences[S];
  const client = useQueryClient();
  const { push } = useToast();
  const query = {
    queryKey: ["view-preference", scope],
    queryFn: async () => (await apiRequest<{ prefs: Prefs }>(pathOf(scope))).prefs,
    // Nobody else changes it. Another tab's choice is seen after a reload.
    staleTime: Infinity,
    retry: false,
  };
  const { data, isPending } = useQuery({ ...query, enabled });
  /** What was chosen here: shown at once, and kept on screen if it cannot be saved. */
  const [chosen, setChosen] = React.useState<Partial<Prefs>>({});

  const { mutate } = useMutation({
    // One after the other, so that the last choice is the one that stays.
    scope: { id: `view-preference:${scope}` },
    // Not after its turn: a list that opens before the save is answered shows the choice too.
    onMutate: async (change: Partial<Prefs>) => {
      await client.ensureQueryData(query);
      client.setQueryData<Prefs>(query.queryKey, (known) => known && { ...known, ...change });
    },
    mutationFn: async (change: Partial<Prefs>) => {
      // The whole of it is sent: what is saved and not known here would be wiped.
      const prefs = { ...(await client.ensureQueryData(query)), ...change };
      // The answer is what was sent, and is not kept: a later choice may have been made, or the
      // cache emptied for the next person.
      await apiRequest(pathOf(scope), { method: "PUT", body: JSON.stringify(prefs) });
    },
    onError: () => push({ message: "This view could not be saved for next time.", tone: "attention" }),
  });
  const save = (change: Partial<Prefs>) => {
    setChosen((current) => ({ ...current, ...change }));
    mutate(change);
  };
  // What could not be read is read again for a save, and is pending then: the choice stays on screen.
  const isReady = !isPending || Object.keys(chosen).length > 0;
  return { prefs: { ...data, ...chosen } as Prefs, isReady, save };
}

type LensScope = { [S in ViewPreferenceScope]: ViewPreferences[S] extends { lens?: string } ? S : never }[ViewPreferenceScope];
type Lens<S extends LensScope> = NonNullable<ViewPreferences[S]["lens"]>;

/**
 * How a list is shown. The address decides when it says something, so that a link shows what it
 * showed; else what was saved, else `usual`. Until `isReady` it is not known: show no list yet.
 */
export function useLens<S extends LensScope>(scope: S, inAddress: Lens<S> | null, setAddress: (lens: Lens<S>) => void, usual: Lens<S>) {
  const { prefs, isReady, save } = useViewPreference(scope);
  return {
    lens: inAddress ?? (prefs.lens as Lens<S> | undefined) ?? usual,
    isReady: inAddress !== null || isReady,
    setLens: (lens: Lens<S>) => {
      setAddress(lens);
      save({ lens } as Partial<ViewPreferences[S]>);
    },
  };
}
