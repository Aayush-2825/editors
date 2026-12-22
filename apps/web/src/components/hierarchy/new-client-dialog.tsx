"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogContent, Input, Label, useToast } from "@/components/ui";
import { api } from "@/lib/api-client";
import { HIERARCHY_KEY } from "@/lib/hierarchy";
import { errorCopy } from "@/lib/reason-copy";

/** The same three fields as on the Team page. Render it only while it is open. */
export function NewClientDialog({ onClose }: { onClose: () => void }) {
  const id = React.useId();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [fields, setFields] = React.useState({ name: "", company: "", contactEmail: "" });
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || fields.name.trim() === "") return;
    setSaving(true);
    setError(null);
    try {
      await api.createClient({
        name: fields.name.trim(),
        company: fields.company.trim() || undefined,
        contactEmail: fields.contactEmail.trim() || undefined,
      });
      push({ message: "Client created.", tone: "success" });
      void queryClient.invalidateQueries({ queryKey: HIERARCHY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["clients"] });
      onClose();
    } catch (failure) {
      setError(errorCopy(failure, "Could not create client."));
      setSaving(false);
    }
  };

  const field = (key: keyof typeof fields, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <div className="flex flex-col gap-1">
      <Label htmlFor={`${id}-${key}`}>{label}</Label>
      <Input
        flat
        id={`${id}-${key}`}
        value={fields[key]}
        autoComplete="off"
        onChange={(event) => setFields((current) => ({ ...current, [key]: event.target.value }))}
        {...props}
      />
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent flat title="New client">
        <form onSubmit={submit} className="flex flex-col gap-4">
          {field("name", "Client name", { required: true, maxLength: 120 })}
          {field("company", "Company (optional)", { maxLength: 120 })}
          {field("contactEmail", "Contact email (optional)", { type: "email" })}
          {error === null ? null : (
            <p role="alert" className="text-body-sm text-status-urgent-fg">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button flat variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button flat variant="primary" type="submit" loading={saving} inert={fields.name.trim() === ""}>
              Create client
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
