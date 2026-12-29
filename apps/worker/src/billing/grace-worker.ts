/**
 * Hourly grace enforcement (§4.4): workspaces with a plan invoice past its
 * grace period move to read-only, the owners of the others are reminded, and
 * storage purchases unpaid after 7 days are voided (B7a). Safe to repeat.
 */
import type { PageClosers } from "@repo/commands";
import type { Database } from "@repo/db";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { enforceOverdueGracePeriods, issueDueInvoices, remindOfGracePeriods, voidStaleStorageInvoicesOf } from "./metering.js";

export const GRACE_QUEUE_NAME = "billing-grace";

export interface GraceJobResult {
  /** Monthly invoices written this run. */
  readonly invoiced: string[];
  /** Workspaces locked this run. */
  readonly locked: string[];
  /** Overdue invoices the owners were reminded of this run. */
  readonly reminded: string[];
  /** Storage invoices voided this run. */
  readonly voided: string[];
  /** Workspaces where a step failed. The others are done, and the next hour tries these again. */
  readonly failed: string[];
}

export async function runGraceJob(db: Database, pages: PageClosers = {}): Promise<GraceJobResult> {
  const failed = new Set<string>();
  const onError = (workspaceId: string) => void failed.add(workspaceId);
  return {
    invoiced: await issueDueInvoices(db, onError),
    locked: await enforceOverdueGracePeriods(db, onError),
    reminded: (await remindOfGracePeriods(db, onError)).map((sent) => sent.invoiceId),
    voided: await voidStaleStorageInvoicesOf(db, onError, pages),
    failed: [...failed],
  };
}

export function createGraceWorker(options: { connection: ConnectionOptions; db: Database; pages?: PageClosers }) {
  return new Worker<unknown, GraceJobResult>(
    GRACE_QUEUE_NAME,
    () => runGraceJob(options.db, options.pages),
    { connection: options.connection, concurrency: 1 },
  );
}

export async function scheduleGraceCheck(connection: ConnectionOptions): Promise<Queue> {
  const queue = new Queue(GRACE_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "grace-check",
    { pattern: "0 * * * *" },
    { name: "grace-check", opts: { removeOnComplete: 20, removeOnFail: 50 } },
  );
  return queue;
}
