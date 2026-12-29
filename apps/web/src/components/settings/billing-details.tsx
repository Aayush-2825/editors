"use client";

/** The owner's own details, printed on the receipts made from now on. */
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, type BillingDetails } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";

export function BillingDetailsForm({ saved, onSaved }: { saved: BillingDetails; onSaved: () => Promise<unknown> }) {
  const { push } = useToast();
  const [values, setValues] = React.useState(saved);
  const [busy, setBusy] = React.useState(false);
  // Somebody else's save, or our own: start again from what the server holds.
  const [version, setVersion] = React.useState(saved.rowVersion);
  if (version !== saved.rowVersion) {
    setVersion(saved.rowVersion);
    setValues(saved);
  }
  const set = (key: "legalName" | "address" | "country" | "taxNumber") => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setValues((current) => ({ ...current, [key]: event.target.value }));
  const isCountryRight = /^([A-Za-z]{2})?$/.test(values.country.trim());

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !isCountryRight) return;
    setBusy(true);
    const { rowVersion, ...details } = values;
    try {
      await api.updateBillingProfile({ ...details, expectedRowVersion: rowVersion });
      push({ message: "Billing details saved.", tone: "success" });
    } catch (error) {
      push({ message: errorCopy(error, "The details could not be saved. Try again."), tone: "urgent" });
    }
    await onSaved();
    setBusy(false);
  };

  return (
    <form onSubmit={(event) => void save(event)} className="flex flex-col gap-3">
      <Field label="Legal name">{(id) => <Input flat id={id} maxLength={160} value={values.legalName} onChange={set("legalName")} />}</Field>
      <Field label="Address">{(id) => <Textarea id={id} rows={3} maxLength={500} value={values.address} onChange={set("address")} />}</Field>
      <Field label="Country code" error={isCountryRight ? undefined : "Use the two letter country code."}>
        {(id, aria) => <Input flat id={id} {...aria} maxLength={2} className="w-24 uppercase" value={values.country} onChange={set("country")} />}
      </Field>
      <Field label="Tax number">{(id) => <Input flat id={id} maxLength={40} value={values.taxNumber} onChange={set("taxNumber")} />}</Field>
      <Button flat type="submit" className="self-start pointer-coarse:min-h-11" loading={busy} inert={!isCountryRight}>
        Save details
      </Button>
    </form>
  );
}
