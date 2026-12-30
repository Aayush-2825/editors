"use client";

import * as React from "react";
import { PAYOUT_RATE_MODES, type PayoutRateMode } from "@repo/shared";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  api,
  type PayoutSummaryResponse,
  type Perm,
  type WorkspaceCurrentResponse,
} from "@/lib/api-client";
import {
  Button,
  Field,
  Input,
  LoadMore,
  PageHeader,
  Section,
  Select,
  SkeletonRows,
  StatusLabel,
  useToast,
  type StatusName,
} from "@/components/ui";
import { locked, offers } from "@/lib/perm";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { useCursorList } from "@/lib/use-cursor-list";
import { CodecArt } from "@/components/icons/codec-art";
import { EmptyState } from "@/components/ui/empty-state";

function formatCents(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  }).format(cents / 100);
}

const STATUS: Record<PayoutSummaryResponse["requests"][number]["status"], { label: string; status: StatusName }> = {
  pending: { label: "Pending", status: "attention" },
  approved: { label: "Approved", status: "info" },
  paid: { label: "Paid", status: "success" },
  rejected: { label: "Rejected", status: "urgent" },
  cancelled: { label: "Cancelled", status: "neutral" },
};
/** A method is typed or sent as free text; one written as a key is read as words. */
const methodLabel = (method: string) =>
  /^[a-z]+(_[a-z]+)+$/.test(method) ? method.charAt(0).toUpperCase() + method.slice(1).replaceAll("_", " ") : method;
type ReviewStatus = "approved" | "paid" | "rejected";
const METHODS = ["Wise", "UPI", "ACH / Wire", "PayPal"];

const requestsOf = (page: PayoutSummaryResponse) => page.requests;
const ledgerOf = (page: PayoutSummaryResponse) => page.ledgerEntries;

export function PayoutsWorkspaceClient() {
  const { push } = useToast();
  const [workspace, setWorkspace] =
    React.useState<WorkspaceCurrentResponse | null>(null);
  const [workspaceLoading, setWorkspaceLoading] = React.useState(true);
  // One endpoint, two lists, each with its own cursor.
  const requestList = useCursorList({
    queryKey: ["payouts", "requests"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) =>
      api
        .getPayoutSummary(undefined, undefined, { requestsCursor: cursor }, signal)
        .then((page) => ({ ...page, nextCursor: page.requestsNextCursor })),
    itemsOf: requestsOf,
  });
  const ledgerList = useCursorList({
    queryKey: ["payouts", "ledger"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) =>
      api
        .getPayoutSummary(undefined, undefined, { ledgerCursor: cursor }, signal)
        .then((page) => ({ ...page, nextCursor: page.ledgerNextCursor })),
    itemsOf: ledgerOf,
  });
  const summary: PayoutSummaryResponse | null = requestList.first
    ? { ...requestList.first, requests: requestList.items, ledgerEntries: ledgerList.items }
    : null;
  const loading = workspaceLoading || requestList.loading || ledgerList.loading;
  const listError = requestList.error ?? ledgerList.error;
  React.useEffect(() => {
    if (listError) push({ message: errorCopy(listError, "Could not load payouts."), tone: "urgent" });
  }, [listError, push]);

  // Request payout form (for editors)
  const [reqAmountDollars, setReqAmountDollars] = React.useState("");
  const [reqMethod, setReqMethod] = React.useState("Wise");
  const [reqDetails, setReqDetails] = React.useState("");
  const [reqNote, setReqNote] = React.useState("");
  const [reqError, setReqError] = React.useState<string | null>(null);
  const [submittingReq, setSubmittingReq] = React.useState(false);

  // Send tip / bonus form
  const [tipEditorId, setTipEditorId] = React.useState("");
  const [tipAmountDollars, setTipAmountDollars] = React.useState("");
  const [tipNote, setTipNote] = React.useState("");
  const [tipError, setTipError] = React.useState<string | null>(null);
  const [sendingTip, setSendingTip] = React.useState(false);

  // Rate configuration
  const [rateEditorId, setRateEditorId] = React.useState("");
  const [rateMode, setRateMode] =
    React.useState<PayoutRateMode>("per_deliverable");
  const [rateDollars, setRateDollars] = React.useState("");
  const [savingRate, setSavingRate] = React.useState(false);

  const [savingEnabled, setSavingEnabled] = React.useState(false);
  /** The request being decided on, and how: until that is done it takes no other decision. */
  const [reviewing, setReviewing] = React.useState<{ id: string; status: ReviewStatus } | null>(null);

  const { reload: reloadRequests } = requestList;
  const { reload: reloadLedger } = ledgerList;
  const loadData = React.useCallback(async () => {
    await Promise.all([reloadRequests(), reloadLedger()]);
  }, [reloadRequests, reloadLedger]);

  React.useEffect(() => {
    let active = true;
    api
      .getCurrentWorkspace()
      .then((ws) => {
        if (active) setWorkspace(ws);
      })
      .catch((err) => {
        if (active) push({ message: errorCopy(err, "Could not load payouts."), tone: "urgent" });
      })
      .finally(() => {
        if (active) setWorkspaceLoading(false);
      });
    return () => {
      active = false;
    };
  }, [push]);

  // Until the person picks one, the forms point at the first editor listed.
  const firstEditorId = summary?.editors[0]?.userId ?? "";
  const tipTargetId = tipEditorId || firstEditorId;
  const rateTargetId = rateEditorId || firstEditorId;

  const perm: Perm = summary?._perm ?? { actions: [] };
  const canManage = offers(perm, "manage_payouts");
  const manageLocked = locked(perm, "manage_payouts");
  const canRequest = offers(perm, "request_payout");
  const lockReason = readOnlyReason(workspace?._perm?.actions.includes("view_billing") ?? false);

  // The reader's own balance. The requests and ledger below may be the whole team's.
  const myRow = summary?.editors.find((e) => e.userId === workspace?.actor.userId) ?? null;

  const handleToggleEnabled = async () => {
    if (!summary || savingEnabled) return;
    setSavingEnabled(true);
    try {
      await api.updatePayoutSettings(!summary.payoutsEnabled);
      push({ message: !summary.payoutsEnabled
          ? "Editor payouts enabled for this workspace."
          : "Editor payouts paused.", tone: "success" });
      await loadData();
    } catch (err) {
      push({ message: errorCopy(err, "Could not update payout settings."), tone: "urgent" });
    } finally {
      setSavingEnabled(false);
    }
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountCents = Math.round(Number(reqAmountDollars) * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0 || submittingReq) {
      return;
    }
    // The browser's own check lets spaces through.
    if (!reqDetails.trim()) {
      setReqError("Enter the handle or account to pay.");
      return;
    }
    setReqError(null);
    setSubmittingReq(true);
    try {
      await api.createPayoutRequest({
        amountCents,
        payoutMethod: reqMethod.trim() || "Wise",
        payoutDetails: reqDetails.trim(),
        note: reqNote.trim() || undefined,
      });
      push({ message: "Payout request submitted.", tone: "success" });
      setReqAmountDollars("");
      setReqNote("");
      await loadData();
    } catch (err) {
      push({ message: errorCopy(err, "Could not submit payout request."), tone: "urgent" });
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleSendTip = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountCents = Math.round(Number(tipAmountDollars) * 100);
    if (
      !tipTargetId ||
      !Number.isFinite(amountCents) ||
      amountCents <= 0 ||
      sendingTip
    ) {
      return;
    }
    if (!tipNote.trim()) {
      setTipError("Say what the tip is for.");
      return;
    }
    setTipError(null);
    setSendingTip(true);
    try {
      await api.createLedgerAdjustment({
        editorUserId: tipTargetId,
        entryType: "tip",
        amountCents,
        currency: "USD",
        note: tipNote.trim(),
      });
      push({ message: "Tip sent to editor ledger.", tone: "success" });
      setTipAmountDollars("");
      setTipNote("");
      await loadData();
    } catch (err) {
      push({ message: errorCopy(err, "Could not send tip."), tone: "urgent" });
    } finally {
      setSendingTip(false);
    }
  };

  const handleSaveRate = async (e: React.FormEvent) => {
    e.preventDefault();
    const rateCents = Math.round(Number(rateDollars) * 100);
    // An empty field reads as 0, which is a rate somebody can have.
    if (!rateTargetId || !rateDollars.trim() || !Number.isFinite(rateCents) || rateCents < 0 || savingRate) {
      return;
    }
    setSavingRate(true);
    try {
      await api.upsertCompensationProfile(rateTargetId, {
        rateMode,
        rateCents,
        currency: "USD",
      });
      push({ message: "Editor rate updated.", tone: "success" });
      setRateDollars("");
      await loadData();
    } catch (err) {
      push({ message: errorCopy(err, "Could not update rate."), tone: "urgent" });
    } finally {
      setSavingRate(false);
    }
  };

  const handleReviewRequest = async (
    requestId: string,
    expectedRowVersion: number,
    status: ReviewStatus,
  ) => {
    if (reviewing) return;
    let externalReference: string | undefined;
    if (status === "paid") {
      const typed = window.prompt("Optional external transfer reference (e.g. Wise/UPI ID):");
      // Cancel gives null and stops here. An empty answer is a payment without a reference.
      if (typed === null) return;
      externalReference = typed.trim() || undefined;
    }
    setReviewing({ id: requestId, status });
    try {
      await api.reviewPayoutRequest(requestId, {
        status,
        expectedRowVersion,
        ...(externalReference ? { externalReference } : {}),
      });
      push({ message: `Payout request marked ${status}.`, tone: "success" });
      await loadData();
    } catch (err) {
      push({ message: errorCopy(err, "Could not update payout request."), tone: "urgent" });
    } finally {
      setReviewing(null);
    }
  };

  const isReviewing = (id: string, status: ReviewStatus) => reviewing?.id === id && reviewing.status === status;

  const editors = summary?.editors.map(({ userId, name }) => (
    <option key={userId} value={userId}>
      {name}
    </option>
  ));

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName={workspace?.workspace.name ?? "Codec Studio"}
      workspaceStatus={workspace?.workspace.status}
      breadcrumbs={[]}
      pageTitle="Payouts & Tips"
      user={
        workspace?.actor
          ? {
              name: workspace.actor.name,
              email: workspace.actor.email,
              role: workspace.actor.role ?? undefined,
            }
          : undefined
      }
    >
      <div data-density="comfortable" className="flex min-w-0 flex-col gap-6 pt-4">
        <PageHeader
          flat
          title="Payouts & Tips"
          secondaryActions={
            canManage && summary
              ? [
                  {
                    label: summary.payoutsEnabled ? "Auto-Accrual: Enabled" : "Enable Auto-Accrual",
                    onClick: () => void handleToggleEnabled(),
                    loading: savingEnabled,
                    disabledReason: manageLocked ? lockReason : undefined,
                  },
                ]
              : []
          }
        />
        {loading ? (
          <SkeletonRows />
        ) : !summary ? (
          <p className="text-body-sm text-fg-secondary">Payouts are not available for your role.</p>
        ) : (
          <>
            {myRow ? (
              <Section title="Your earnings">
                <dl className="grid grid-cols-2 gap-x-3 gap-y-4 sm:flex sm:flex-wrap sm:gap-x-10">
                  <Figure label="Owed Now" value={formatCents(myRow.owedNowCents, myRow.currency)} />
                  <Figure label="Approved This Month" value={formatCents(myRow.approvedThisMonthCents, myRow.currency)} />
                  <Figure label="Tips & Bonuses" value={formatCents(myRow.totalTipsCents, myRow.currency)} />
                  <Figure
                    label={`Current Rate (${myRow.rateMode.replaceAll("_", " ")})`}
                    value={formatCents(myRow.rateCents, myRow.currency)}
                  />
                </dl>
              </Section>
            ) : null}

            {canRequest || canManage ? (
              <div className="mt-6 grid gap-x-12 gap-y-8 border-t border-subtle pt-6 lg:grid-cols-2">
                {canRequest ? (
                  <Section title="Request Payout">
                    <form onSubmit={handleSubmitRequest} className="flex flex-col gap-3">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Amount (USD)">
                          {(id) => (
                            <Input
                              flat
                              id={id}
                              type="number"
                              step="0.01"
                              min="0.01"
                              value={reqAmountDollars}
                              onChange={(e) => setReqAmountDollars(e.target.value)}
                              placeholder="150.00"
                              required
                            />
                          )}
                        </Field>
                        <Field label="Method">
                          {(id) => (
                            <Select id={id} value={reqMethod} onChange={(e) => setReqMethod(e.target.value)}>
                              {METHODS.map((method) => (
                                <option key={method} value={method}>
                                  {method}
                                </option>
                              ))}
                            </Select>
                          )}
                        </Field>
                      </div>
                      <Field label="Payout handle / account" error={reqError}>
                        {(id, invalid) => (
                          <Input
                            {...invalid}
                            flat
                            id={id}
                            value={reqDetails}
                            onChange={(e) => setReqDetails(e.target.value)}
                            placeholder="name@upi or Wise email / IBAN"
                            required
                          />
                        )}
                      </Field>
                      <Field label="Note (optional)">
                        {(id) => (
                          <Input
                            flat
                            id={id}
                            value={reqNote}
                            onChange={(e) => setReqNote(e.target.value)}
                            placeholder="December cuts payout"
                          />
                        )}
                      </Field>
                      <Button
                        flat
                        type="submit"
                        variant="primary"
                        className="self-start"
                        loading={submittingReq}
                        disabledReason={locked(perm, "request_payout") ? lockReason : undefined}
                      >
                        Submit Payout Request
                      </Button>
                    </form>
                  </Section>
                ) : null}

                {canManage ? (
                  <Section title="Send Editor Tip / Bonus">
                    <form onSubmit={handleSendTip} className="flex flex-col gap-3">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Editor">
                          {(id) => (
                            <Select id={id} value={tipTargetId} onChange={(e) => setTipEditorId(e.target.value)}>
                              {editors}
                            </Select>
                          )}
                        </Field>
                        <Field label="Tip Amount (USD)">
                          {(id) => (
                            <Input
                              flat
                              id={id}
                              type="number"
                              step="0.01"
                              min="0.01"
                              value={tipAmountDollars}
                              onChange={(e) => setTipAmountDollars(e.target.value)}
                              placeholder="25.00"
                              required
                            />
                          )}
                        </Field>
                      </div>
                      <Field label="Reason / Shoutout" error={tipError}>
                        {(id, invalid) => (
                          <Input
                            {...invalid}
                            flat
                            id={id}
                            value={tipNote}
                            onChange={(e) => setTipNote(e.target.value)}
                            placeholder="Fast turnaround on Launch Cut v3"
                            required
                          />
                        )}
                      </Field>
                      <Button
                        flat
                        type="submit"
                        // One main action: for someone who is paid, that is asking for it.
                        variant={canRequest ? "secondary" : "primary"}
                        className="self-start"
                        loading={sendingTip}
                        disabledReason={manageLocked ? lockReason : undefined}
                      >
                        Send Tip
                      </Button>
                    </form>
                  </Section>
                ) : null}
              </div>
            ) : null}

            {canManage ? (
              <Section title="Configure Editor Rate" divided>
                <form onSubmit={handleSaveRate} className="grid items-end gap-3 sm:flex sm:flex-wrap">
                  <div className="sm:w-48">
                    <Field label="Editor">
                      {(id) => (
                        <Select id={id} value={rateTargetId} onChange={(e) => setRateEditorId(e.target.value)}>
                          {editors}
                        </Select>
                      )}
                    </Field>
                  </div>
                  <div className="sm:w-48">
                    <Field label="Rate Mode">
                      {(id) => (
                        <Select id={id} value={rateMode} onChange={(e) => setRateMode(e.target.value as PayoutRateMode)}>
                          {PAYOUT_RATE_MODES.map((mode) => (
                            <option key={mode} value={mode}>
                              {mode.replaceAll("_", " ")}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  </div>
                  <div className="sm:w-36">
                    <Field label="Rate (USD)">
                      {(id) => (
                        <Input
                          flat
                          id={id}
                          type="number"
                          step="0.01"
                          min="0"
                          value={rateDollars}
                          onChange={(e) => setRateDollars(e.target.value)}
                          placeholder="75.00"
                          required
                        />
                      )}
                    </Field>
                  </div>
                  <Button
                    flat
                    type="submit"
                    className="justify-self-start"
                    loading={savingRate}
                    disabledReason={manageLocked ? lockReason : undefined}
                  >
                    Save Rate
                  </Button>
                </form>
              </Section>
            ) : null}

            <Section title="Payout Requests" divided>
              {summary.requests.length === 0 ? (
                <EmptyState flat icon={<CodecArt name="empty-invoices" />} message="No payout requests submitted yet." />
              ) : (
                <ul aria-label="Payout Requests" className="divide-y divide-subtle">
                  {summary.requests.map((req) => (
                    <li key={req.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <div className="flex min-w-0 flex-col gap-1">
                        <p className="text-body-sm font-semibold text-fg-primary">
                          {req.editorName} · {formatCents(req.amountCents, req.currency)} via {methodLabel(req.payoutMethod)}
                        </p>
                        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-caption text-fg-secondary">
                          <StatusLabel {...STATUS[req.status]} className="text-caption" />
                          <span className="min-w-0 break-words">{req.payoutDetails}</span>
                          {req.externalReference ? <span className="min-w-0 break-words">{`Ref: ${req.externalReference}`}</span> : null}
                        </div>
                      </div>
                      {(req.status === "pending" && offers(req._perm, "payout_reject")) ||
                      ((req.status === "pending" || req.status === "approved") && offers(req._perm, "payout_settle")) ? (
                        <div className="flex shrink-0 items-center gap-2">
                          {req.status === "pending" && offers(req._perm, "payout_settle") ? (
                            <Button
                              flat
                              size="sm"
                              disabledReason={locked(req._perm, "payout_settle") ? lockReason : undefined}
                              loading={isReviewing(req.id, "approved")}
                              inert={reviewing !== null}
                              onClick={() => void handleReviewRequest(req.id, req.rowVersion, "approved")}
                            >
                              Approve
                            </Button>
                          ) : null}
                          {/* mark_paid runs from approved only (§4.4). */}
                          {req.status === "approved" && offers(req._perm, "payout_settle") ? (
                            <Button
                              flat
                              size="sm"
                              disabledReason={locked(req._perm, "payout_settle") ? lockReason : undefined}
                              loading={isReviewing(req.id, "paid")}
                              inert={reviewing !== null}
                              onClick={() => void handleReviewRequest(req.id, req.rowVersion, "paid")}
                            >
                              Mark Paid
                            </Button>
                          ) : null}
                          {req.status === "pending" && offers(req._perm, "payout_reject") ? (
                            <Button
                              flat
                              size="sm"
                              variant="destructive"
                              disabledReason={locked(req._perm, "payout_reject") ? lockReason : undefined}
                              loading={isReviewing(req.id, "rejected")}
                              inert={reviewing !== null}
                              onClick={() => void handleReviewRequest(req.id, req.rowVersion, "rejected")}
                            >
                              Reject
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {requestList.hasMore ? <LoadMore flat loading={requestList.loadingMore} onClick={requestList.loadMore} /> : null}
            </Section>

            <Section title="Ledger History" divided>
              {summary.ledgerEntries.length === 0 ? (
                <EmptyState flat icon={<CodecArt name="empty-invoices" />} message="No earnings or tips recorded yet." />
              ) : (
                <ul aria-label="Ledger History" className="divide-y divide-subtle">
                  {summary.ledgerEntries.map((entry) => (
                    <li key={entry.id} className="flex items-center justify-between gap-4 py-3">
                      <div className="flex min-w-0 flex-col gap-1">
                        <p className="text-body-sm font-semibold text-fg-primary">
                          {entry.editorName} · {entry.note}
                        </p>
                        <p className="text-caption text-fg-secondary first-letter:uppercase">{entry.entryType.replaceAll("_", " ")}</p>
                      </div>
                      <span className="shrink-0 text-body-sm font-semibold text-fg-primary">
                        {entry.amountCents >= 0 ? "+" : ""}
                        {formatCents(entry.amountCents, entry.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {ledgerList.hasMore ? <LoadMore flat loading={ledgerList.loadingMore} onClick={ledgerList.loadMore} /> : null}
            </Section>
          </>
        )}
      </div>
    </AppStudioFrame>
  );
}

const Figure = ({ label, value }: { label: string; value: string }) => (
  <div className="flex min-w-0 flex-col-reverse justify-end sm:min-w-20">
    <dt className="text-caption text-fg-secondary">{label}</dt>
    <dd className="text-h2 text-fg-strong">{value}</dd>
  </div>
);
