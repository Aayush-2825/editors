import { BYTES_PER_GB_DECIMAL } from "@repo/shared";

/** `$1,200.00`: an amount the server keeps in hundredths, in its own currency. */
export function money(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
  } catch {
    // A currency code the browser does not know.
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

/**
 * A price as it is typed, in hundredths, without a float on the way: `19.99` is 1999.
 * Null for anything that is not a positive amount with two decimals at most.
 */
export function toCents(text: string): number | null {
  const parts = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!parts) return null;
  const cents = Number(parts[1]) * 100 + Number((parts[2] ?? "").padEnd(2, "0"));
  return cents > 0 ? cents : null;
}

/** Storage as it is sold, in decimal units: `1.4 TB`, `500 GB`. */
export function storageSize(bytes: number): string {
  const gb = bytes / BYTES_PER_GB_DECIMAL;
  if (gb >= 1000) return `${(gb / 1000).toFixed(1)} TB`;
  return `${gb >= 10 || gb === 0 ? Math.round(gb) : gb.toFixed(2)} GB`;
}

export const storageUsed = (billedBytes: number, quotaBytes: number) => `${storageSize(billedBytes)} of ${storageSize(quotaBytes)}`;
