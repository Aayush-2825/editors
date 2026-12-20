"use client";

import * as React from "react";
import { GiftIcon, WalletIcon } from "lucide-react";
import { PAYOUT_RATE_MODES, type PayoutRateMode } from "@repo/shared";
import {
  Button,
  Input,
  Label,
  RenderBar,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import {
  api,
  type PayoutSummaryResponse,
  type Perm,
  type WorkspaceCurrentResponse,
} from "@/lib/api-client";
import { LoadMore } from "@/components/ui/data-table";
import { useCursorList } from "@/lib/use-cursor-list";
import { errorCopy } from "@/lib/reason-copy";

function formatCents(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  }).format(cents / 100);
}

/** Shown disabled when only the read-only lock stops it (§5.10). */
const offers = (perm: Perm, action: string) =>
  perm.actions.includes(action) || perm.denied?.[action] === "read_only";
const locked = (perm: Perm, action: string) => perm.denied?.[action] === "read_only";

const requestsOf = (page: PayoutSummaryResponse) => page.requests;
const ledgerOf = (page: PayoutSummaryResponse) => page.ledgerEntries;

export function PayoutsWorkspaceClient() {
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
    if (listError) toast.error(errorCopy(listError, "Could not load payouts."));
  }, [listError]);

  // Request payout form (for editors)
  const [reqAmountDollars, setReqAmountDollars] = React.useState("");
  const [reqMethod, setReqMethod] = React.useState("Wise");
  const [reqDetails, setReqDetails] = React.useState("");
  const [reqNote, setReqNote] = React.useState("");
  const [submittingReq, setSubmittingReq] = React.useState(false);

  // Send tip / bonus form
  const [tipEditorId, setTipEditorId] = React.useState("");
  const [tipAmountDollars, setTipAmountDollars] = React.useState("");
  const [tipNote, setTipNote] = React.useState("");
  const [sendingTip, setSendingTip] = React.useState(false);

  // Rate configuration
  const [rateEditorId, setRateEditorId] = React.useState("");
  const [rateMode, setRateMode] =
    React.useState<PayoutRateMode>("per_deliverable");
  const [rateDollars, setRateDollars] = React.useState("");
  const [savingRate, setSavingRate] = React.useState(false);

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
        if (active) toast.error(errorCopy(err, "Could not load payouts."));
      })
      .finally(() => {
        if (active) setWorkspaceLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Until the person picks one, the forms point at the first editor listed.
  const firstEditorId = summary?.editors[0]?.userId ?? "";
  const tipTargetId = tipEditorId || firstEditorId;
  const rateTargetId = rateEditorId || firstEditorId;

  const perm: Perm = summary?._perm ?? { actions: [] };
  const canManage = offers(perm, "manage_payouts");
  const manageLocked = locked(perm, "manage_payouts");
  const canRequest = offers(perm, "request_payout");

  const myRow =
    summary && workspace
      ? (summary.editors.find((e) => e.userId === workspace.actor.userId) ?? summary.editors[0] ?? null)
      : null;

  const handleToggleEnabled = async () => {
    if (!summary) return;
    try {
      await api.updatePayoutSettings(!summary.payoutsEnabled);
      toast.success(
        !summary.payoutsEnabled
          ? "Editor payouts enabled for this workspace."
          : "Editor payouts paused.",
      );
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not update payout settings."),
      );
    }
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountCents = Math.round(Number(reqAmountDollars) * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0 || submittingReq) {
      return;
    }
    setSubmittingReq(true);
    try {
      await api.createPayoutRequest({
        amountCents,
        payoutMethod: reqMethod.trim() || "Wise",
        payoutDetails: reqDetails.trim(),
        note: reqNote.trim() || undefined,
      });
      toast.success("Payout request submitted.");
      setReqAmountDollars("");
      setReqNote("");
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not submit payout request."),
      );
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
      !tipNote.trim() ||
      sendingTip
    ) {
      return;
    }
    setSendingTip(true);
    try {
      await api.createLedgerAdjustment({
        editorUserId: tipTargetId,
        entryType: "tip",
        amountCents,
        currency: "USD",
        note: tipNote.trim(),
      });
      toast.success("Tip sent to editor ledger.");
      setTipAmountDollars("");
      setTipNote("");
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not send tip."),
      );
    } finally {
      setSendingTip(false);
    }
  };

  const handleSaveRate = async (e: React.FormEvent) => {
    e.preventDefault();
    const rateCents = Math.round(Number(rateDollars) * 100);
    if (!rateTargetId || !Number.isFinite(rateCents) || rateCents < 0 || savingRate) {
      return;
    }
    setSavingRate(true);
    try {
      await api.upsertCompensationProfile(rateTargetId, {
        rateMode,
        rateCents,
        currency: "USD",
      });
      toast.success("Editor rate updated.");
      setRateDollars("");
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not update rate."),
      );
    } finally {
      setSavingRate(false);
    }
  };

  const handleReviewRequest = async (
    requestId: string,
    expectedRowVersion: number,
    status: "approved" | "paid" | "rejected",
  ) => {
    try {
      const externalReference =
        status === "paid"
          ? window.prompt("Optional external transfer reference (e.g. Wise/UPI ID):") ??
            undefined
          : undefined;
      await api.reviewPayoutRequest(requestId, {
        status,
        expectedRowVersion,
        externalReference,
      });
      toast.success(`Payout request marked ${status}.`);
      await loadData();
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not update payout request."),
      );
    }
  };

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
      headerActions={
        canManage && summary ? (
          <Button
            type="button"
            size="sm"
            disabled={manageLocked}
            variant={summary.payoutsEnabled ? "secondary" : "brand"}
            onClick={() => {
              void handleToggleEnabled();
            }}
          >
            {summary.payoutsEnabled
              ? "Auto-Accrual: Enabled"
              : "Enable Auto-Accrual"}
          </Button>
        ) : null
      }
    >
      {loading ? (
        <RenderBar label="Loading payouts & ledger" />
      ) : !summary ? (
        <div className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
          Payouts are not available for your role.
        </div>
      ) : (
        <div className="space-y-6">
          {myRow ? (
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-md border border-border bg-card p-card">
                <p className="text-xs text-muted-foreground">Owed Now</p>
                <p className="mt-1 font-mono text-2xl font-medium text-foreground">
                  {formatCents(myRow.owedNowCents, myRow.currency)}
                </p>
              </div>
              <div className="rounded-md border border-border bg-card p-card">
                <p className="text-xs text-muted-foreground">
                  Approved This Month
                </p>
                <p className="mt-1 font-mono text-2xl font-medium text-foreground">
                  {formatCents(myRow.approvedThisMonthCents, myRow.currency)}
                </p>
              </div>
              <div className="rounded-md border border-border bg-card p-card">
                <p className="text-xs text-muted-foreground">Tips &amp; Bonuses</p>
                <p className="mt-1 font-mono text-2xl font-medium text-foreground">
                  {formatCents(myRow.totalTipsCents, myRow.currency)}
                </p>
              </div>
              <div className="rounded-md border border-border bg-card p-card">
                <p className="text-xs text-muted-foreground">Current Rate</p>
                <p className="mt-1 font-mono text-xl font-medium text-foreground">
                  {formatCents(myRow.rateCents, myRow.currency)}{" "}
                  <span className="text-xs text-muted-foreground">
                    ({myRow.rateMode.replaceAll("_", " ")})
                  </span>
                </p>
              </div>
            </div>
          ) : null}

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Request Payout Form (Editor only) */}
            {canRequest ? (
              <form
                onSubmit={handleSubmitRequest}
                className="space-y-3 rounded-md border border-border bg-card p-card"
              >
                <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <WalletIcon className="size-4" />
                  Request Payout
                </h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="req-amount">Amount (USD)</Label>
                    <Input
                      id="req-amount"
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={reqAmountDollars}
                      onChange={(e) => setReqAmountDollars(e.target.value)}
                      placeholder="150.00"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="req-method">Method</Label>
                    <Select value={reqMethod} onValueChange={setReqMethod}>
                      <SelectTrigger id="req-method">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Wise">Wise</SelectItem>
                        <SelectItem value="UPI">UPI</SelectItem>
                        <SelectItem value="ACH / Wire">ACH / Wire</SelectItem>
                        <SelectItem value="PayPal">PayPal</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="req-details">Payout handle / account</Label>
                  <Input
                    id="req-details"
                    value={reqDetails}
                    onChange={(e) => setReqDetails(e.target.value)}
                    placeholder="name@upi or Wise email / IBAN"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="req-note">Note (optional)</Label>
                  <Input
                    id="req-note"
                    value={reqNote}
                    onChange={(e) => setReqNote(e.target.value)}
                    placeholder="December cuts payout"
                  />
                </div>
                <Button type="submit" disabled={submittingReq || locked(perm, "request_payout")}>
                  {submittingReq ? "Submitting..." : "Submit Payout Request"}
                </Button>
              </form>
            ) : null}

            {/* Send Tip / Bonus Form */}
            {canManage ? (
              <form
                onSubmit={handleSendTip}
                className="space-y-3 rounded-md border border-border bg-card p-card"
              >
                <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <GiftIcon className="size-4" />
                  Send Editor Tip / Bonus
                </h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="tip-editor">Editor</Label>
                    <Select value={tipTargetId} onValueChange={setTipEditorId}>
                      <SelectTrigger id="tip-editor">
                        <SelectValue placeholder="Select editor" />
                      </SelectTrigger>
                      <SelectContent>
                        {summary.editors.map((ed) => (
                          <SelectItem key={ed.userId} value={ed.userId}>
                            {ed.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="tip-amount">Tip Amount (USD)</Label>
                    <Input
                      id="tip-amount"
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={tipAmountDollars}
                      onChange={(e) => setTipAmountDollars(e.target.value)}
                      placeholder="25.00"
                      required
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="tip-note">Reason / Shoutout</Label>
                  <Input
                    id="tip-note"
                    value={tipNote}
                    onChange={(e) => setTipNote(e.target.value)}
                    placeholder="Fast turnaround on Launch Cut v3"
                    required
                  />
                </div>
                <Button type="submit" variant="brand" disabled={sendingTip || manageLocked}>
                  {sendingTip ? "Sending..." : "Send Tip"}
                </Button>
              </form>
            ) : null}
          </div>

          {/* Compensation Profile Setup */}
          {canManage ? (
            <form
              onSubmit={handleSaveRate}
              className="flex flex-wrap items-end gap-3 rounded-md border border-border bg-card p-card"
            >
              <div className="w-48 space-y-1">
                <Label htmlFor="rate-editor">Configure Editor Rate</Label>
                <Select value={rateTargetId} onValueChange={setRateEditorId}>
                  <SelectTrigger id="rate-editor">
                    <SelectValue placeholder="Select editor" />
                  </SelectTrigger>
                  <SelectContent>
                    {summary.editors.map((ed) => (
                      <SelectItem key={ed.userId} value={ed.userId}>
                        {ed.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="w-48 space-y-1">
                <Label htmlFor="rate-mode">Rate Mode</Label>
                <Select
                  value={rateMode}
                  onValueChange={(v) => setRateMode(v as PayoutRateMode)}
                >
                  <SelectTrigger id="rate-mode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PAYOUT_RATE_MODES.map((m) => (
                      <SelectItem key={m} value={m}>
                        {m.replaceAll("_", " ")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="w-36 space-y-1">
                <Label htmlFor="rate-amount">Rate (USD)</Label>
                <Input
                  id="rate-amount"
                  type="number"
                  step="0.01"
                  min="0"
                  value={rateDollars}
                  onChange={(e) => setRateDollars(e.target.value)}
                  placeholder="75.00"
                  required
                />
              </div>
              <Button type="submit" variant="outline" disabled={savingRate || manageLocked}>
                {savingRate ? "Saving..." : "Save Rate"}
              </Button>
            </form>
          ) : null}

          {/* Payout Requests Table */}
          <div className="rounded-md border border-border bg-card p-card">
            <h2 className="mb-3 text-sm font-medium text-foreground">
              Payout Requests
            </h2>
            {summary.requests.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No payout requests submitted yet.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {summary.requests.map((req) => (
                  <div
                    key={req.id}
                    className="flex flex-col gap-2 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <p className="font-medium text-foreground">
                        {req.editorName} ·{" "}
                        {formatCents(req.amountCents, req.currency)} via{" "}
                        {req.payoutMethod}
                      </p>
                      <p className="text-muted-foreground">
                        {req.payoutDetails} · Status: {req.status}
                        {req.externalReference
                          ? ` · Ref: ${req.externalReference}`
                          : ""}
                      </p>
                    </div>
                    {(req.status === "pending" && offers(req._perm, "payout_reject")) ||
                    ((req.status === "pending" || req.status === "approved") &&
                      offers(req._perm, "payout_settle")) ? (
                      <div className="flex items-center gap-1.5">
                        {req.status === "pending" && offers(req._perm, "payout_settle") ? (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={locked(req._perm, "payout_settle")}
                            onClick={() => {
                              void handleReviewRequest(req.id, req.rowVersion, "approved");
                            }}
                          >
                            Approve
                          </Button>
                        ) : null}
                        {/* mark_paid runs from approved only (§4.4). */}
                        {req.status === "approved" && offers(req._perm, "payout_settle") ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={locked(req._perm, "payout_settle")}
                            onClick={() => {
                              void handleReviewRequest(req.id, req.rowVersion, "paid");
                            }}
                          >
                            Mark Paid
                          </Button>
                        ) : null}
                        {req.status === "pending" && offers(req._perm, "payout_reject") ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={locked(req._perm, "payout_reject")}
                            className="text-destructive"
                            onClick={() => {
                              void handleReviewRequest(req.id, req.rowVersion, "rejected");
                            }}
                          >
                            Reject
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
            {requestList.hasMore ? <LoadMore loading={requestList.loadingMore} onClick={requestList.loadMore} /> : null}
          </div>

          {/* Ledger Entries */}
          <div className="rounded-md border border-border bg-card p-card">
            <h2 className="mb-3 text-sm font-medium text-foreground">
              Ledger History
            </h2>
            {summary.ledgerEntries.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No earnings or tips recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {summary.ledgerEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between py-2 text-xs"
                  >
                    <div>
                      <p className="font-medium text-foreground">
                        {entry.editorName} · {entry.note}
                      </p>
                      <p className="text-muted-foreground uppercase">
                        {entry.entryType}
                      </p>
                    </div>
                    <span className="font-mono font-medium text-foreground">
                      {entry.amountCents >= 0 ? "+" : ""}
                      {formatCents(entry.amountCents, entry.currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {ledgerList.hasMore ? <LoadMore loading={ledgerList.loadingMore} onClick={ledgerList.loadMore} /> : null}
          </div>
        </div>
      )}
    </AppStudioFrame>
  );
}
