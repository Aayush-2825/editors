"use client";

import * as React from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { today } from "@/lib/hierarchy";

export interface LinkSettingsValue {
  canComment: boolean;
  canApprove: boolean;
  canDownload: boolean;
  passcode: string;
  /** The day it ends, as a date field has it. */
  expires: string;
}

export type LinkPermission = "canComment" | "canApprove" | "canDownload";

const PERMISSIONS: Record<LinkPermission, string> = {
  canComment: "Allow comments",
  canApprove: "Allow approvals by the people you ask",
  canDownload: "Allow downloads",
};

/** Four characters at least, as the server asks; none is no passcode. */
const isPasscodeOk = (passcode: string) => passcode.trim() === "" || passcode.trim().length >= 4;

/** Why a day cannot be the last one, or null. */
export const dayProblem = (day: string) => (day !== "" && day < today() ? "Choose today or a later day." : null);

/** What is wrong with the settings, field by field. They are filled in already, so it is said at once. */
export const linkProblems = ({ passcode, expires }: Pick<LinkSettingsValue, "passcode" | "expires">) => ({
  passcode: isPasscodeOk(passcode) ? null : "Use at least 4 characters for the passcode.",
  expires: dayProblem(expires),
});

/** A tick with its words, both of which can be pressed. */
export function CheckField({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: React.ReactNode;
}) {
  const id = React.useId();
  return (
    <label htmlFor={id} className="flex min-h-control-flat items-center gap-3 text-body-sm text-fg-primary pointer-coarse:min-h-11">
      <Checkbox id={id} checked={checked} onCheckedChange={(next) => onChange(next === true)} />
      {children}
    </label>
  );
}

/** What a link allows, its passcode and its last day: the same for a new link, a sent one and a changed one. */
export function LinkSettings({
  value,
  onChange,
  permissions,
  passcodeLabel = "Passcode (optional)",
  problems = linkProblems(value),
}: {
  value: LinkSettingsValue;
  onChange: (change: Partial<LinkSettingsValue>) => void;
  permissions: readonly LinkPermission[];
  passcodeLabel?: string;
  /** Where not every value is new: a link that has ended keeps its day. */
  problems?: ReturnType<typeof linkProblems>;
}) {
  return (
    <>
      <div className="flex flex-col">
        {permissions.map((key) => (
          <CheckField key={key} checked={value[key]} onChange={(checked) => onChange({ [key]: checked })}>
            {PERMISSIONS[key]}
          </CheckField>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={passcodeLabel} error={problems.passcode}>
          {(id, invalid) => (
            <Input
              flat
              id={id}
              {...invalid}
              type="password"
              autoComplete="new-password"
              maxLength={64}
              value={value.passcode}
              onChange={(event) => onChange({ passcode: event.target.value })}
            />
          )}
        </Field>
        <Field label="Last day (optional)" error={problems.expires}>
          {(id, invalid) => (
            <Input flat id={id} {...invalid} type="date" min={today()} value={value.expires} onChange={(event) => onChange({ expires: event.target.value })} />
          )}
        </Field>
      </div>
    </>
  );
}
