"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { NO_CLIENT_ROOT } from "@repo/shared";
import { Button, Checkbox, Dialog, DialogContent, Input, Label, Select, Textarea, useToast } from "@/components/ui";
import { api } from "@/lib/api-client";
import { HIERARCHY_KEY, plural } from "@/lib/hierarchy";
import { errorCopy } from "@/lib/reason-copy";
import { CLIENTS_CUT, fetchAllClients } from "@/lib/use-cursor-list";
import { useHierarchy } from "./hierarchy-context";

export interface NewProjectDialogProps {
  /** Where it goes. Left out, the client is chosen here and it goes directly under it. */
  place?: { client: { id: string; name: string }; containerId: string | null };
  onClose: () => void;
}

/** Render it only while it is open. */
export function NewProjectDialog({ place, onClose }: NewProjectDialogProps) {
  const id = React.useId();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const canViewTeam = useHierarchy().perm?.actions.includes("view_team") ?? false;
  const clients = useQuery({ queryKey: ["clients", "all"], queryFn: fetchAllClients, enabled: canViewTeam });
  const [name, setName] = React.useState("");
  const [clientId, setClientId] = React.useState(place?.client.id ?? NO_CLIENT_ROOT);
  const [due, setDue] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [grantContacts, setGrantContacts] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const contacts = clients.data?.items.find((client) => client.id === clientId)?.contactCount ?? 0;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || name.trim() === "") return;
    setSaving(true);
    setError(null);
    try {
      await api.createProject({
        name: name.trim(),
        description: notes.trim() || null,
        clientId: clientId === NO_CLIENT_ROOT ? null : clientId,
        status: "active",
        dueAt: due ? new Date(`${due}T23:59:59Z`).toISOString() : null,
        ...(place?.containerId ? { containerId: place.containerId } : {}),
        ...(grantContacts && contacts > 0 ? { grantClientContacts: true } : {}),
      });
      push({ message: "Project created.", tone: "success" });
      void queryClient.invalidateQueries({ queryKey: HIERARCHY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      onClose();
    } catch (failure) {
      setError(errorCopy(failure, "Could not create project."));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent flat title="New project">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-name`}>Project name</Label>
            <Input
              flat
              id={`${id}-name`}
              value={name}
              maxLength={140}
              required
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {place ? (
              <div className="flex flex-col gap-1">
                <span className="text-body-sm font-semibold text-fg-primary">Client</span>
                <span className="flex min-h-control-flat items-center truncate text-body-sm text-fg-secondary">
                  {place.client.name}
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${id}-client`}>Client</Label>
                <Select
                  id={`${id}-client`}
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
              </div>
            )}
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${id}-due`}>Deadline</Label>
              <Input flat id={`${id}-due`} type="date" value={due} onChange={(event) => setDue(event.target.value)} />
            </div>
          </div>
          {!place && clients.data?.truncated ? <p className="text-caption text-fg-muted">{CLIENTS_CUT}</p> : null}
          {contacts > 0 ? (
            <label className="flex min-h-control-flat items-center gap-2 text-body-sm text-fg-primary pointer-coarse:min-h-11">
              <Checkbox checked={grantContacts} onCheckedChange={(checked) => setGrantContacts(checked === true)} />
              {`Give this client's contacts access (${plural(contacts, "person", "people")})`}
            </label>
          ) : null}
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-notes`}>Brief notes</Label>
            <Textarea id={`${id}-notes`} value={notes} maxLength={4000} onChange={(event) => setNotes(event.target.value)} />
          </div>
          {error === null ? null : (
            <p role="alert" className="text-body-sm text-status-urgent-fg">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button flat variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button flat variant="primary" type="submit" loading={saving} inert={name.trim() === ""}>
              Create project
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
