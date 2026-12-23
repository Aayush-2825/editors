"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { NO_CLIENT_ROOT } from "@repo/shared";
import { Checkbox, Field, FormDialog, InlineLabel, Input, Select, Textarea, useToast } from "@/components/ui";
import { api } from "@/lib/api-client";
import { endOfDay, HIERARCHY_KEY, plural } from "@/lib/hierarchy";
import { CLIENTS_CUT, fetchAllClients } from "@/lib/use-cursor-list";
import { useHierarchy } from "./hierarchy-context";

export interface NewProjectDialogProps {
  /** Where it goes. Left out, the client is chosen here and it goes directly under it. */
  place?: { client: { id: string; name: string }; containerId: string | null };
  onClose: () => void;
}

export function NewProjectDialog({ place, onClose }: NewProjectDialogProps) {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const canViewTeam = useHierarchy().perm?.actions.includes("view_team") ?? false;
  const clients = useQuery({ queryKey: ["clients", "all"], queryFn: fetchAllClients, enabled: canViewTeam });
  const [name, setName] = React.useState("");
  const [clientId, setClientId] = React.useState(place?.client.id ?? NO_CLIENT_ROOT);
  const [due, setDue] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [grantContacts, setGrantContacts] = React.useState(false);
  const contacts = clients.data?.items.find((client) => client.id === clientId)?.contactCount ?? 0;

  return (
    <FormDialog
      title="New project"
      submitLabel="Create project"
      ready={name.trim() !== ""}
      failure="Could not create project."
      onClose={onClose}
      onSubmit={async () => {
        await api.createProject({
          name: name.trim(),
          description: notes.trim() || null,
          clientId: clientId === NO_CLIENT_ROOT ? null : clientId,
          status: "active",
          dueAt: endOfDay(due),
          ...(place?.containerId ? { containerId: place.containerId } : {}),
          ...(grantContacts && contacts > 0 ? { grantClientContacts: true } : {}),
        });
        push({ message: "Project created.", tone: "success" });
        void queryClient.invalidateQueries({ queryKey: HIERARCHY_KEY });
        void queryClient.invalidateQueries({ queryKey: ["projects"] });
      }}
    >
      <Field label="Project name">
        {(id) => (
          <Input
            flat
            id={id}
            value={name}
            maxLength={140}
            required
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      {place ? (
        <InlineLabel label="Client" text={place.client.name} />
      ) : (
        <Field label="Client">
          {(id) => (
            <Select
              id={id}
              value={clientId}
              onChange={(event) => {
                setClientId(event.target.value);
                setGrantContacts(false);
              }}
            >
              <option value={NO_CLIENT_ROOT}>No client</option>
              {clients.data?.items.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.company ? `${client.name} (${client.company})` : client.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {!place && clients.data?.truncated ? <p className="text-caption text-fg-muted">{CLIENTS_CUT}</p> : null}
      {contacts > 0 ? (
        <label className="flex min-h-control-flat items-center gap-2 text-body-sm text-fg-primary pointer-coarse:min-h-11">
          <Checkbox checked={grantContacts} onCheckedChange={(checked) => setGrantContacts(checked === true)} />
          {`Give this client's contacts access (${plural(contacts, "person", "people")})`}
        </label>
      ) : null}
      <Field label="Deadline">
        {(id) => <Input flat id={id} type="date" value={due} onChange={(event) => setDue(event.target.value)} />}
      </Field>
      <Field label="Brief notes">
        {(id) => <Textarea id={id} value={notes} maxLength={4000} onChange={(event) => setNotes(event.target.value)} />}
      </Field>
    </FormDialog>
  );
}
