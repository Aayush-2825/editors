"use client";

import * as React from "react";
import {
  AlertCircleIcon,
  CreditCardIcon,
  HardDriveIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { BYTES_PER_GB_DECIMAL, GRACE_PERIOD_DAYS } from "@repo/shared";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  Input,
  LevelMeter,
  Skeleton,
  toast,
} from "@repo/ui";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { LoadMore } from "@/components/ui/data-table";
import { api, type BillingInvoiceRow } from "@/lib/api-client";
import { useCursorList } from "@/lib/use-cursor-list";
import { errorCopy } from "@/lib/reason-copy";

type BillingData = Awaited<ReturnType<typeof api.getWorkspaceBilling>>;

const invoicesOf = (page: { invoices: BillingInvoiceRow[] }) => page.invoices;

export default function BillingPage() {
  const [data, setData] = React.useState<BillingData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [storageGb, setStorageGb] = React.useState("100");
  const [busy, setBusy] = React.useState(false);

  const invoices = useCursorList({
    queryKey: ["billing-invoices"],
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => api.listBillingInvoices(undefined, { cursor }, signal),
    itemsOf: invoicesOf,
  });
  const { reload: reloadInvoices } = invoices;

  const loadBilling = React.useCallback(async () => {
    const [res] = await Promise.all([api.getWorkspaceBilling(), reloadInvoices()]);
    setData(res);
  }, [reloadInvoices]);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await api.getWorkspaceBilling();
        if (active) setData(res);
      } catch (err) {
        if (active) {
          setErrorMsg(
            errorCopy(err, "Agency owner access required for billing."),
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // One key per payment attempt, so a double click or a retry makes one invoice.
  const checkoutKeys = React.useRef(new Map<string, string>());

  const handleCheckout = async (provider: "stripe" | "razorpay") => {
    const key = checkoutKeys.current.get(provider) ?? crypto.randomUUID();
    checkoutKeys.current.set(provider, key);
    setBusy(true);
    try {
      const res = await api.createBillingInvoice({ provider }, key);
      checkoutKeys.current.delete(provider);
      await loadBilling();
      toast.success(`Invoice created via ${provider}.`);
      if (res.checkoutUrl) {
        window.open(res.checkoutUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      toast.error(errorCopy(err, "Could not create invoice."));
    } finally {
      setBusy(false);
    }
  };

  // The key belongs to one purchase intent: a retry of it reuses the key, and
  // only success or a different amount starts a new one.
  const storageIntent = React.useRef<{ gigabytes: number; key: string } | null>(null);

  const handlePurchaseStorage = async () => {
    const gigabytes = Number(storageGb);
    if (!Number.isInteger(gigabytes) || gigabytes < 1 || gigabytes > 1000) {
      toast.error("Enter a whole number of GB from 1 to 1000.");
      return;
    }
    if (storageIntent.current?.gigabytes !== gigabytes) {
      storageIntent.current = { gigabytes, key: crypto.randomUUID() };
    }
    setBusy(true);
    try {
      const res = await api.purchaseStorage({ gigabytes, provider: "manual" }, storageIntent.current.key);
      storageIntent.current = null;
      await loadBilling();
      toast.success(`Invoice created for ${gigabytes} GB.`);
      if (res.checkoutUrl) {
        window.open(res.checkoutUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      toast.error(
        errorCopy(err, "Could not purchase storage."),
      );
    } finally {
      setBusy(false);
    }
  };

  // Read-only: payment is confirmed by the provider, never by this button.
  const handleRefresh = async () => {
    setBusy(true);
    try {
      await loadBilling();
      toast.success("Billing status refreshed.");
    } catch (err) {
      toast.error(errorCopy(err, "Could not refresh billing."));
    } finally {
      setBusy(false);
    }
  };

  // Actions come from the server; paying stays allowed in a read-only workspace.
  const can = (action: string) => Boolean(data?._perm.actions.includes(action));

  const pricePerGbCents = data?.planConfig.storagePricePerGbCents;
  const storagePriceLabel =
    pricePerGbCents === undefined
      ? "Extra storage has no price yet. Contact support to add it."
      : `${new Intl.NumberFormat(undefined, {
          style: "currency",
          currency: data?.planConfig.currency ?? "USD",
        }).format(pricePerGbCents / 100)} per GB.`;

  const billedGb = (data?.billedBytes ?? 0) / BYTES_PER_GB_DECIMAL;
  const previewGb = (data?.previewBytes ?? 0) / BYTES_PER_GB_DECIMAL;
  const quotaGb = Math.max(
    1,
    (data?.planConfig.storageQuotaBytes ?? 500_000_000_000) / BYTES_PER_GB_DECIMAL,
  );

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName="Studio"
      breadcrumbs={[{ label: "Billing & Storage" }]}
      pageTitle="Billing & Storage Metering"
    >
      {loading ? (
        <Skeleton className="h-64 w-full rounded-2xl" />
      ) : errorMsg ? (
        <Alert variant="warning">
          <AlertCircleIcon />
          <AlertTitle>Billing restricted</AlertTitle>
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      ) : data ? (
        <div className="space-y-6">
          {data.workspaceStatus === "read_only" ? (
            <Alert variant="warning">
              <ShieldAlertIcon />
              <AlertTitle>Workspace is read-only</AlertTitle>
              <AlertDescription>
                An invoice is past its grace period of {GRACE_PERIOD_DAYS} days.
                Uploads, task changes and new comments are paused until the
                payment is confirmed. Existing files and playback stay
                available.
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="grid gap-4 md:grid-cols-3">
            <div className="rounded-2xl border border-border bg-surface p-card md:col-span-2">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <HardDriveIcon className="size-4 text-fg-muted" />
                  <h2 className="text-sm font-medium text-foreground">
                    Billed Storage ({data.planConfig.tierName})
                  </h2>
                </div>
                <Badge
                  variant={
                    data.quotaState.level === "ok"
                      ? "success"
                      : data.quotaState.level === "blocked_110"
                        ? "destructive"
                        : "warning"
                  }
                >
                  {data.quotaState.percentUsed}% used
                </Badge>
              </div>
              <div className="space-y-2">
                <p className="font-mono text-2xl font-semibold text-foreground">
                  {billedGb.toFixed(2)} GB{" "}
                  <span className="text-sm font-normal text-muted-foreground">
                    / {quotaGb.toFixed(0)} GB
                  </span>
                </p>
                <LevelMeter used={billedGb} total={quotaGb} unit="GB" />
                <p className="text-xs text-muted-foreground">
                  Derived HLS previews ({previewGb.toFixed(2)} GB) are excluded from billed storage.
                </p>
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-2xl border border-border bg-surface p-card">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <CreditCardIcon className="size-4 text-emerald-400" />
                  <h2 className="text-sm font-medium text-foreground">Plan & Overage</h2>
                </div>
                <p className="text-xs text-muted-foreground">
                  Status: <span className="text-foreground">{data.workspaceStatus}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  Burst cap: {100 + data.planConfig.burstPercent}% · Overage:{" "}
                  {data.planConfig.overageEnabled ? "Enabled" : "Disabled"}
                </p>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                {can("billing_pay") ? (
                  <>
                    <Button size="sm" variant="brand" disabled={busy} onClick={() => void handleCheckout("stripe")}>
                      Pay via Stripe
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void handleCheckout("razorpay")}>
                      Razorpay
                    </Button>
                  </>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void handleRefresh()}
                >
                  Refresh status
                </Button>
              </div>
            </div>
          </div>

          {can("billing_purchase_storage") ? (
            <div className="rounded-2xl border border-border bg-surface p-card">
              <div className="mb-3 flex items-center gap-2">
                <HardDriveIcon className="size-4 text-fg-muted" />
                <h3 className="text-sm font-medium text-foreground">
                  Add storage capacity
                </h3>
              </div>
              <Field>
                <FieldLabel htmlFor="storage-gb">Extra gigabytes</FieldLabel>
                <FieldDescription>
                  Capacity is added to the workspace entitlement only after the
                  payment is confirmed by the provider webhook. {storagePriceLabel}
                </FieldDescription>
                <FieldContent>
                  <div className="flex flex-wrap items-center gap-3">
                    <Input
                      id="storage-gb"
                      type="number"
                      min={1}
                      max={1000}
                      step={1}
                      value={storageGb}
                      onChange={(event) => setStorageGb(event.target.value)}
                      className="w-32"
                    />
                    <Button
                      size="sm"
                      variant="brand"
                      disabled={busy || pricePerGbCents === undefined}
                      onClick={() => void handlePurchaseStorage()}
                    >
                      Purchase storage
                    </Button>
                  </div>
                </FieldContent>
              </Field>
            </div>
          ) : null}

          <div className="rounded-2xl border border-border bg-surface p-card">
            <h3 className="mb-3 text-sm font-medium text-foreground">
              Invoices ({invoices.items.length}{invoices.hasMore ? "+" : ""})
            </h3>
            {invoices.error ? (
              <p className="text-xs text-muted-foreground">{errorCopy(invoices.error, "Could not load invoices.")}</p>
            ) : invoices.loading ? (
              <Skeleton className="h-10 w-full rounded-xl" />
            ) : invoices.items.length === 0 ? (
              <p className="text-xs text-muted-foreground">No invoices recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {invoices.items.map((inv) => (
                  <div
                    key={inv.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/40 px-4 py-2.5 text-xs"
                  >
                    <span className="font-mono text-foreground">
                      ${(inv.amountCents / 100).toFixed(2)} {inv.currency} · {inv.provider}
                    </span>
                    <div className="flex items-center gap-2">
                      <Badge variant={inv.status === "paid" ? "success" : "warning"}>
                        {inv.status}
                      </Badge>
                      <span className="font-mono text-muted-foreground">
                        Due {new Date(inv.dueAt).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {invoices.hasMore ? <LoadMore loading={invoices.loadingMore} onClick={invoices.loadMore} /> : null}
          </div>
        </div>
      ) : null}
    </AppStudioFrame>
  );
}
