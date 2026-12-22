"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Field, FormDialog, Input, useToast } from "@/components/ui";
import { api } from "@/lib/api-client";
import { HIERARCHY_KEY } from "@/lib/hierarchy";

/** The same three fields as on the Team page. */
export function NewClientDialog({ onClose }: { onClose: () => void }) {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [fields, setFields] = React.useState({ name: "", company: "", contactEmail: "" });

  const field = (key: keyof typeof fields, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <Field label={label}>
      {(id) => (
        <Input
          flat
          id={id}
          value={fields[key]}
          autoComplete="off"
          onChange={(event) => setFields((current) => ({ ...current, [key]: event.target.value }))}
          {...props}
        />
      )}
    </Field>
  );

  return (
    <FormDialog
      title="New client"
      submitLabel="Create client"
      ready={fields.name.trim() !== ""}
      failure="Could not create client."
      onClose={onClose}
      onSubmit={async () => {
        await api.createClient({
          name: fields.name.trim(),
          company: fields.company.trim() || undefined,
          contactEmail: fields.contactEmail.trim() || undefined,
        });
        push({ message: "Client created.", tone: "success" });
        void queryClient.invalidateQueries({ queryKey: HIERARCHY_KEY });
        void queryClient.invalidateQueries({ queryKey: ["clients"] });
      }}
    >
      {field("name", "Client name", { required: true, maxLength: 120 })}
      {field("company", "Company (optional)", { maxLength: 120 })}
      {field("contactEmail", "Contact email (optional)", { type: "email" })}
    </FormDialog>
  );
}
