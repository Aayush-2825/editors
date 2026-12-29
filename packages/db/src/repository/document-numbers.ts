import { sql } from "drizzle-orm";
import type { Database } from "../client.js";
import { billingDocumentCounters } from "../schema/tables.js";

export type DocumentSeries = "INV" | "RCT";

/**
 * Consecutive numbers per series and year, at most 16 characters. Called inside
 * the transaction that uses the number, so a failure leaves no gap.
 */
export async function nextDocumentNumber(executor: Pick<Database, "execute">, series: DocumentSeries, now = new Date()): Promise<string> {
  const year = now.getUTCFullYear();
  const { rows } = await executor.execute<{ last_number: number }>(sql`
    INSERT INTO ${billingDocumentCounters} AS counter (series, year, last_number) VALUES (${series}, ${year}, 1)
    ON CONFLICT (series, year) DO UPDATE SET last_number = counter.last_number + 1
    RETURNING last_number`);
  return `${series}-${year}-${String(rows[0]!.last_number).padStart(6, "0")}`;
}
