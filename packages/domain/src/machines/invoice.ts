import { defineMachine } from "../machine.js";

/** What an invoice may become (BILLING-AUTOMATION-PLAN §4.1). Nothing leaves `paid`. */
export const INVOICE_STATES = ["open", "overdue", "paid", "void"] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];

export const INVOICE_COMMANDS = ["mark_overdue", "pay", "void"] as const;
export type InvoiceCommand = (typeof INVOICE_COMMANDS)[number];

export const invoiceMachine = defineMachine<InvoiceState, InvoiceCommand, undefined>({
  name: "workspace.invoice",
  states: INVOICE_STATES,
  commands: INVOICE_COMMANDS,
  initial: "open",
  terminal: ["paid"],
  transitions: [
    { from: "open", to: "overdue", command: "mark_overdue", actors: ["system", "platform_admin"], effects: ["audit"], allowedWhenReadOnly: true },
    // A voided invoice that money arrives for is honoured.
    { from: ["open", "overdue", "void"], to: "paid", command: "pay", actors: ["system", "platform_admin"], effects: ["audit"], allowedWhenReadOnly: true },
    { from: ["open", "overdue"], to: "void", command: "void", actors: ["system", "platform_admin"], effects: ["audit"], allowedWhenReadOnly: true },
  ],
});

/** One visit to a payment page (§4.2). If the money came, it came: `succeeded` is reachable from every other state. */
export const PAYMENT_ATTEMPT_STATES = ["creating", "open", "succeeded", "expired", "abandoned"] as const;
export type PaymentAttemptState = (typeof PAYMENT_ATTEMPT_STATES)[number];

export const PAYMENT_ATTEMPT_COMMANDS = ["page_opened", "succeed", "expire", "abandon"] as const;
export type PaymentAttemptCommand = (typeof PAYMENT_ATTEMPT_COMMANDS)[number];

export const paymentAttemptMachine = defineMachine<PaymentAttemptState, PaymentAttemptCommand, undefined>({
  name: "billing.payment_attempt",
  states: PAYMENT_ATTEMPT_STATES,
  commands: PAYMENT_ATTEMPT_COMMANDS,
  initial: "creating",
  terminal: ["succeeded"],
  transitions: [
    { from: "creating", to: "open", command: "page_opened", actors: ["system"], allowedWhenReadOnly: true },
    { from: ["creating", "open", "expired", "abandoned"], to: "succeeded", command: "succeed", actors: ["system", "platform_admin"], effects: ["audit"], allowedWhenReadOnly: true },
    { from: ["creating", "open"], to: "expired", command: "expire", actors: ["system"], allowedWhenReadOnly: true },
    { from: ["creating", "open"], to: "abandoned", command: "abandon", actors: ["system", "platform_admin"], allowedWhenReadOnly: true },
  ],
});
