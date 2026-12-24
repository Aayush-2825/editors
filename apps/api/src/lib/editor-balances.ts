import {
  and,
  editorLedgerEntries,
  gte,
  inArray,
  payoutRequests,
  sumOrZero,
  type ScopedRepository,
} from "@repo/db";

/** Balances for a set of editors in a fixed number of queries. */
export async function editorBalances(
  repo: Pick<ScopedRepository, "select">,
  editorUserIds: readonly string[],
) {
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);

  const ofLedger = inArray(editorLedgerEntries.editorUserId, [...editorUserIds]);
  const earned = await repo
    .select({
      userId: editorLedgerEntries.editorUserId,
      entryType: editorLedgerEntries.entryType,
      total: sumOrZero(editorLedgerEntries.amountCents),
    })
    .from(editorLedgerEntries)
    .where(ofLedger)
    .groupBy(editorLedgerEntries.editorUserId, editorLedgerEntries.entryType);
  const thisMonth = await repo
    .select({
      userId: editorLedgerEntries.editorUserId,
      total: sumOrZero(editorLedgerEntries.amountCents),
    })
    .from(editorLedgerEntries)
    .where(and(ofLedger, gte(editorLedgerEntries.createdAt, monthStart)))
    .groupBy(editorLedgerEntries.editorUserId);
  const claimed = await repo
    .select({
      userId: payoutRequests.editorUserId,
      total: sumOrZero(payoutRequests.amountCents),
    })
    .from(payoutRequests)
    .where(
      and(
        inArray(payoutRequests.editorUserId, [...editorUserIds]),
        inArray(payoutRequests.status, ["pending", "approved", "paid"]),
      ),
    )
    .groupBy(payoutRequests.editorUserId);

  return (userId: string) => {
    const mine = earned.filter((row) => row.userId === userId);
    const totalEarnedCents = mine.reduce((sum, row) => sum + Number(row.total), 0);
    const totalTipsCents = Number(mine.find((row) => row.entryType === "tip")?.total ?? 0);
    const totalClaimedCents = Number(claimed.find((row) => row.userId === userId)?.total ?? 0);
    return {
      totalEarnedCents,
      totalTipsCents,
      totalClaimedCents,
      approvedThisMonthCents: Number(thisMonth.find((row) => row.userId === userId)?.total ?? 0),
      owedNowCents: Math.max(0, totalEarnedCents - totalClaimedCents),
    };
  };
}
