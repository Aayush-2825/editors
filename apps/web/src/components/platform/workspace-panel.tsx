"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { MAX_GRACE_DAYS, PAYMENT_REFERENCE_LENGTH, VOID_REASON_LENGTH, type WorkspaceStatus } from "@repo/shared";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { ErrorState } from "@/components/ui/error-state";
import { Field } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Section } from "@/components/ui/section";
import { Select } from "@/components/ui/select";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StatusLabel } from "@/components/ui/status-label";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { api, type PlatformInvoiceRow, type PlatformWorkspaceBilling, type PlatformWorkspaceRow } from "@/lib/api-client";
import { endOfDay, today } from "@/lib/hierarchy";
import { money, storageUsed, toCents } from "@/lib/money";
import { errorCopy } from "@/lib/reason-copy";
import { buildWorkspaceOrigin } from "@/lib/tenant";
import { day, INVOICE_STATUS, SETUP_FEE, WORKSPACE_STATUS } from "./status";
import { PLATFORM, useCommand } from "./use-command";

type Billing = PlatformWorkspaceBilling["workspace"];
type Command = ReturnType<typeof useCommand>;

/** One agency: its money and status, with what a platform admin may do about them. */
export function WorkspacePanel({ workspaceId, slug }: { workspaceId: string; slug: string }) {
  const command = useCommand();
  const billing = useQuery({
    queryKey: [...PLATFORM, "workspace", workspaceId],
    queryFn: () => api.getPlatformWorkspaceBilling(workspaceId),
    staleTime: 0,
  });
  // People counts, payouts and the lock's source come with the list of workspaces.
  const people = useQuery({
    queryKey: [...PLATFORM, "workspace", workspaceId, "people"],
    queryFn: async () => (await api.listPlatformWorkspaces({ search: slug, limit: 100 })).workspaces.find(({ id }) => id === workspaceId) ?? null,
    staleTime: 0,
  });

  if (billing.error) {
    return <ErrorState flat message={errorCopy(billing.error, "This workspace could not be loaded.")} onRetry={() => void billing.refetch()} />;
  }
  if (!billing.data) return <SkeletonRows />;
  const { workspace, billedBytes, invoices } = billing.data;
  const { status, label } = WORKSPACE_STATUS[workspace.status];
  return (
    <div className="flex flex-col pt-2">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-body-sm">
        <dt className="text-fg-secondary">Status</dt>
        <dd>
          <StatusLabel status={status} label={label} />
        </dd>
        <dt className="text-fg-secondary">Storage</dt>
        <dd className="tabular-nums">{storageUsed(billedBytes, workspace.planConfig.storageQuotaBytes)}</dd>
        <dt className="text-fg-secondary">Setup fee</dt>
        <dd>{SETUP_FEE[workspace.setupFeeStatus]}</dd>
      </dl>
      <a
        href={typeof window === "undefined" ? "#" : buildWorkspaceOrigin(workspace.slug, window.location.origin)}
        className={flatButtonVariants({ variant: "ghost", className: "self-start" })}
      >
        Open workspace
      </a>
      <Status workspace={workspace} command={command} />
      <Invoices workspace={workspace} invoices={invoices} command={command} />
      <Plan key={workspace.rowVersion} workspace={workspace} command={command} />
      {people.data ? <Owner row={people.data} command={command} /> : null}
    </div>
  );
}

/** The moves the billing machine allows a platform admin, one per press. */
const MOVES: Record<WorkspaceStatus, readonly { to: WorkspaceStatus; label: string }[]> = {
  active: [
    { to: "past_due", label: "Mark past due" },
    { to: "read_only", label: "Lock read-only" },
    { to: "suspended", label: "Suspend" },
  ],
  past_due: [
    { to: "active", label: "Reactivate" },
    { to: "read_only", label: "Lock read-only" },
    { to: "suspended", label: "Suspend" },
  ],
  read_only: [
    { to: "active", label: "Unlock" },
    { to: "suspended", label: "Suspend" },
  ],
  suspended: [{ to: "active", label: "Unsuspend" }],
};

function Status({ workspace, command }: { workspace: Billing; command: Command }) {
  const [reason, setReason] = React.useState("");
  // An overdue lock is lifted by a payment; support's own lock over it is not.
  const canTakeOver = workspace.status === "read_only" && workspace.lockSource !== "admin";
  const moves = canTakeOver ? [{ to: "read_only" as const, label: "Lock by support" }, ...MOVES.read_only] : MOVES[workspace.status];
  // Locking a workspace by hand is the admin's own lock, and says why (§4.4).
  const needsReason = workspace.status === "active" || canTakeOver;
  return (
    <Section title="Status" divided>
      {needsReason ? (
        <Field label="Reason for a lock (kept in the audit log)">
          {(id) => <Input flat id={id} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />}
        </Field>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {moves.map(({ to, label }) => {
          const why = to === "read_only" && needsReason ? reason.trim() : undefined;
          return (
            <ConfirmButton
              flat
              key={to}
              variant={to === "suspended" ? "destructive" : "secondary"}
              label={label}
              confirmLabel={`Confirm: ${label.toLowerCase()} ${workspace.name}`}
              inert={why === ""}
              loading={command.busy}
              onConfirm={async () => {
                const done = await command.run(
                  { status: to, version: workspace.rowVersion, why },
                  () => api.updateWorkspaceStatus(workspace.id, to, workspace.rowVersion, why),
                  `${workspace.name} is now ${WORKSPACE_STATUS[to].label.toLowerCase()}.`,
                );
                if (done) setReason("");
              }}
            />
          );
        })}
      </div>
    </Section>
  );
}

function Invoices({ workspace, invoices, command }: { workspace: Billing; invoices: PlatformInvoiceRow[]; command: Command }) {
  const [adding, setAdding] = React.useState(false);
  const [amount, setAmount] = React.useState("");
  const [due, setDue] = React.useState("");
  const currency = workspace.planConfig.currency ?? "USD";
  const cents = toCents(amount);
  return (
    <Section title="Invoices" count={invoices.length} divided action={{ label: adding ? "Cancel" : "New invoice", onClick: () => setAdding(!adding) }}>
      {adding ? (
        <div className="flex flex-col gap-3">
          <Field label={`Amount (${currency})`}>
            {(id) => <Input flat id={id} inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />}
          </Field>
          <Field label="Due date (optional)">
            {(id) => <Input flat id={id} type="date" min={today()} value={due} onChange={(event) => setDue(event.target.value)} />}
          </Field>
          <ConfirmButton
            flat
            variant="secondary"
            className="self-start"
            label="Create invoice"
            confirmLabel={`Confirm ${money(cents ?? 0, currency)} to ${workspace.name}`}
            inert={cents === null}
            loading={command.busy}
            onConfirm={async () => {
              const dueAt = endOfDay(due);
              const done = await command.run(
                { amountCents: cents!, currency, ...(dueAt ? { dueAt } : {}) },
                (body, key) => api.createPlatformInvoice(workspace.id, body, key),
                "Invoice created.",
              );
              if (done) {
                setAmount("");
                setDue("");
                setAdding(false);
              }
            }}
          />
        </div>
      ) : null}
      {invoices.length === 0 ? <p className="text-body-sm text-fg-muted">No invoices yet.</p> : null}
      <ul className="flex flex-col">
        {invoices.map((invoice) => (
          <Invoice key={invoice.id} workspace={workspace} invoice={invoice} command={command} />
        ))}
      </ul>
      <ConfirmButton
        flat
        variant="secondary"
        className="self-start"
        label="Run grace check"
        confirmLabel={`Confirm grace check of ${workspace.name}`}
        loading={command.busy}
        onConfirm={async () => {
          await command.run({ check: workspace.id, at: workspace.rowVersion }, () => api.runPlatformGraceCheck(workspace.id), "Grace check done.");
        }}
      />
    </Section>
  );
}

type Act = "pay" | "void" | "grace";

function Invoice({ workspace, invoice, command }: { workspace: Billing; invoice: PlatformInvoiceRow; command: Command }) {
  const [open, setOpen] = React.useState<Act | null>(null);
  const amount = money(invoice.amountCents, invoice.currency);
  const isUnpaid = invoice.status === "open" || invoice.status === "overdue";
  const { status, label } = INVOICE_STATUS[invoice.status as keyof typeof INVOICE_STATUS];
  const toggle = (act: Act) => (
    <Button flat size="sm" variant="ghost" aria-expanded={open === act} onClick={() => setOpen(open === act ? null : act)}>
      {act === "pay" ? "Record payment" : act === "void" ? "Void" : "Extend grace"}
    </Button>
  );
  return (
    <li className="flex flex-col gap-2 border-t border-subtle py-2 first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="text-body-sm text-fg-strong tabular-nums">
          {amount}
          {invoice.storageGb ? ` · ${invoice.storageGb} GB of storage` : ""}
        </span>
        <StatusLabel status={status} label={label} />
      </div>
      <p className="text-caption text-fg-muted">
        {invoice.status === "paid" && invoice.paidAt
          ? `Paid ${day(invoice.paidAt)}${invoice.paymentReference ? ` · ${invoice.paymentReference}` : ""}`
          : invoice.status === "void"
            ? (invoice.voidReason ?? "Voided")
            : `Due ${day(invoice.dueAt)}${invoice.graceUntil ? ` · locks ${day(invoice.graceUntil)}` : ""}`}
      </p>
      {isUnpaid ? (
        <div className="flex flex-wrap gap-1">
          {toggle("pay")}
          {toggle("void")}
          {/* A storage order locks nothing, so it has no grace to extend. */}
          {invoice.storageGb ? null : toggle("grace")}
        </div>
      ) : null}
      {isUnpaid && open ? (
        <InvoiceForm act={open} workspace={workspace} invoice={invoice} command={command} onDone={() => setOpen(null)} />
      ) : null}
    </li>
  );
}

const METHODS = [
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
] as const;

function InvoiceForm({
  act,
  workspace,
  invoice,
  command,
  onDone,
}: {
  act: Act;
  workspace: Billing;
  invoice: PlatformInvoiceRow;
  command: Command;
  onDone: () => void;
}) {
  const [method, setMethod] = React.useState<(typeof METHODS)[number]["value"]>("bank_transfer");
  const [text, setText] = React.useState("");
  const [date, setDate] = React.useState("");
  const amount = money(invoice.amountCents, invoice.currency);
  // Once for the form: a day short of the limit, so that the end of it is still inside.
  const [last] = React.useState(() => new Date(Date.now() + (MAX_GRACE_DAYS - 1) * 86_400_000).toISOString().slice(0, 10));
  const send = async <B,>(body: B, request: (key: string) => Promise<unknown>, done: string) => {
    if (await command.run({ act, invoice: invoice.id, body }, (_, key) => request(key), done)) onDone();
  };
  const props = { flat: true, variant: "secondary" as const, className: "self-start", loading: command.busy };

  if (act === "pay") {
    return (
      <div className="flex flex-col gap-3">
        <Field label="Paid by">
          {(id) => (
            <Select id={id} value={method} onChange={(event) => setMethod(event.target.value as typeof method)}>
              {METHODS.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Reference (optional)">
          {(id) => <Input flat id={id} value={text} maxLength={PAYMENT_REFERENCE_LENGTH} onChange={(event) => setText(event.target.value)} />}
        </Field>
        <Field label="Paid on (today if empty)">
          {(id) => <Input flat id={id} type="date" max={today()} value={date} onChange={(event) => setDate(event.target.value)} />}
        </Field>
        <ConfirmButton
          {...props}
          label="Record it as paid"
          confirmLabel={`Confirm ${amount} from ${workspace.name}`}
          onConfirm={() => {
            const body = {
              method,
              ...(text.trim() ? { reference: text.trim() } : {}),
              // The start of that day: a later hour of today would be in the future.
              ...(date && date < today() ? { paidAt: `${date}T00:00:00Z` } : {}),
            };
            return send(body, (key) => api.recordInvoicePayment(workspace.id, invoice.id, body, key), "Payment recorded.");
          }}
        />
      </div>
    );
  }
  if (act === "void") {
    return (
      <div className="flex flex-col gap-3">
        <Field label="Reason (seen by platform admins only)">
          {(id) => <Input flat id={id} value={text} maxLength={VOID_REASON_LENGTH} onChange={(event) => setText(event.target.value)} />}
        </Field>
        <ConfirmButton
          {...props}
          variant="destructive"
          label="Void it"
          confirmLabel={`Confirm void of ${amount} to ${workspace.name}`}
          inert={text.trim() === ""}
          onConfirm={() => {
            const body = { reason: text.trim() };
            return send(body, (key) => api.voidPlatformInvoice(workspace.id, invoice.id, body, key), "Invoice voided.");
          }}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Field label="Lock no earlier than the end of">
        {(id) => <Input flat id={id} type="date" min={today()} max={last} value={date} onChange={(event) => setDate(event.target.value)} />}
      </Field>
      <ConfirmButton
        {...props}
        label="Set the date"
        confirmLabel={`Confirm grace for ${amount} of ${workspace.name}`}
        inert={date === ""}
        onConfirm={() => {
          const body = { until: endOfDay(date)! };
          return send(body, (key) => api.extendInvoiceGrace(workspace.id, invoice.id, body, key), "Grace extended.");
        }}
      />
    </div>
  );
}

/** Prices are typed in whole units and sent in hundredths. */
function Plan({ workspace, command }: { workspace: Billing; command: Command }) {
  const { planConfig } = workspace;
  const typed = (cents?: number) => (cents === undefined ? "" : (cents / 100).toFixed(2));
  const [price, setPrice] = React.useState(typed(planConfig.priceCents));
  const [currency, setCurrency] = React.useState(planConfig.currency ?? "USD");
  const [storage, setStorage] = React.useState(typed(planConfig.storagePricePerGbCents));
  const [reference, setReference] = React.useState("");
  const priceCents = price.trim() ? toCents(price) : undefined;
  const storagePricePerGbCents = storage.trim() ? toCents(storage) : undefined;
  // A currency goes with a price: alone it would be dropped, and "Prices saved" would be untrue.
  const isCurrencyAlone = currency !== (planConfig.currency ?? "USD") && !priceCents;
  const isReady =
    !isCurrencyAlone &&
    priceCents !== null &&
    storagePricePerGbCents !== null &&
    (priceCents !== undefined || storagePricePerGbCents !== undefined) &&
    /^[A-Z]{3}$/.test(currency);
  return (
    <Section title={`Plan and prices · ${planConfig.tierName}`} divided>
      <Field label="Price per period">
        {(id) => <Input flat id={id} inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />}
      </Field>
      <Field label="Currency">
        {(id) => <Input flat id={id} value={currency} maxLength={3} onChange={(event) => setCurrency(event.target.value.toUpperCase())} />}
      </Field>
      <Field label="Price per extra GB">
        {(id) => <Input flat id={id} inputMode="decimal" value={storage} onChange={(event) => setStorage(event.target.value)} />}
      </Field>
      {isCurrencyAlone ? (
        <p role="alert" className="text-caption text-status-urgent-fg">
          Enter a price per period to change the currency.
        </p>
      ) : null}
      <ConfirmButton
        flat
        variant="secondary"
        className="self-start"
        label="Save prices"
        confirmLabel={`Confirm ${priceCents ? money(priceCents, currency) : "new prices"} for ${workspace.name}`}
        inert={!isReady}
        loading={command.busy}
        onConfirm={async () => {
          const body = {
            ...(priceCents ? { priceCents, currency } : {}),
            ...(storagePricePerGbCents ? { storagePricePerGbCents } : {}),
          };
          await command.run({ ...body, at: workspace.rowVersion }, () => api.updateWorkspaceSettings(workspace.id, body), "Prices saved.");
        }}
      />
      {workspace.setupFeeStatus === "pending" ? (
        <div className="flex flex-col gap-3">
          <Field label="Setup fee reference (optional)">
            {(id) => (
              <Input flat id={id} value={reference} maxLength={PAYMENT_REFERENCE_LENGTH} onChange={(event) => setReference(event.target.value)} />
            )}
          </Field>
          <div className="flex flex-wrap gap-2">
            {(["paid", "waived"] as const).map((to) => (
              <ConfirmButton
                flat
                key={to}
                variant="secondary"
                label={to === "paid" ? "Mark setup fee paid" : "Waive setup fee"}
                confirmLabel={`Confirm: setup fee of ${workspace.name} ${to}`}
                loading={command.busy}
                onConfirm={async () => {
                  await command.run(
                    { status: to, expectedRowVersion: workspace.rowVersion, ...(reference.trim() ? { reference: reference.trim() } : {}) },
                    (body, key) => api.recordSetupFee(workspace.id, body, key),
                    "Setup fee recorded.",
                  );
                }}
              />
            ))}
          </div>
        </div>
      ) : null}
    </Section>
  );
}

function Owner({ row, command }: { row: PlatformWorkspaceRow; command: Command }) {
  const id = React.useId();
  return (
    <Section title="Owner and payouts" divided>
      <label htmlFor={id} className="flex min-h-control-flat items-center gap-3 text-body-sm">
        <Checkbox
          id={id}
          checked={row.payoutsEnabled}
          disabled={command.busy}
          onCheckedChange={(next) =>
            void command.run(
              { payouts: next === true, at: row.rowVersion },
              () => api.updateWorkspaceSettings(row.id, { payoutsEnabled: next === true }),
              `Editor payouts ${next === true ? "enabled" : "disabled"} for ${row.name}.`,
            )
          }
        />
        Editor payouts
      </label>
      {row.memberCount === 0 ? (
        <ConfirmButton
          flat
          variant="secondary"
          className="self-start"
          label="Resend owner invitation"
          confirmLabel={`Confirm: mail the owner of ${row.name}`}
          loading={command.busy}
          onConfirm={async () => {
            await command.run({ resend: row.id }, (_, key) => api.resendOwnerInvitation(row.id, key), "Invitation sent again.");
          }}
        />
      ) : (
        <p className="text-body-sm text-fg-muted">{`${row.memberCount} ${row.memberCount === 1 ? "member" : "members"}`}</p>
      )}
    </Section>
  );
}
