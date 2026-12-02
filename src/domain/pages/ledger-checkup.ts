// The Ledger check-up report (GET /api/ledger-checkup): the shared loader, the
// stored dismissals and the runner, put together. Read-only; it runs only when
// the person opens the check-up (no schedule, no cache, no AI).
import { loadCheckupDismissals } from "../app-repository-ledger-checkup";
import { findClearTransferPairs } from "../ledger-checkup/clear-transfer-pairs";
import { loadCheckupFacts } from "../ledger-checkup/loader";
import { runLedgerCheckup, type CheckupReport } from "../ledger-checkup/runner";
import { todayInAppTimeZone } from "../../lib/app-calendar";

export interface LedgerCheckupDto extends CheckupReport {
  ok: true;
  generatedAt: string;
  // How many unlinked transfer pairs are clear (ledger-checkup/clear-transfer-
  // pairs.ts), in the person's view: the count "Link these N clear pairs" shows.
  clearTransferPairCount: number;
  // The grouped line those pairs make on the page, in place of one card each
  // (their findings are counted but not listed): the newest few and the
  // months they span. Null when there are none.
  clearTransferPairs: ClearTransferPairsSummaryDto | null;
}

export interface ClearTransferPairsSummaryDto {
  firstMonth: string;
  lastMonth: string;
  rows: Array<{ date: string; amountMinor: number; currency: string; fromAccountName: string; toAccountName: string }>;
}

// How many pairs the grouped line names; the rest are counted.
export const CLEAR_PAIR_SUMMARY_ROWS = 3;

export function readLedgerCheckupView(value: string | null): string | null {
  if (value === null || value === "") {
    return "household";
  }
  return /^[A-Za-z0-9_-]{1,100}$/.test(value) ? value : null;
}

export async function buildLedgerCheckupDto(
  db: D1Database,
  options: { view?: string; includeDismissed?: boolean; today?: string } = {}
): Promise<LedgerCheckupDto> {
  const [facts, dismissals] = await Promise.all([
    loadCheckupFacts(db, options.today ?? todayInAppTimeZone()),
    loadCheckupDismissals(db)
  ]);
  // Read from the facts already loaded: no further statement.
  const view = options.view && options.view !== "household" ? options.view : null;
  const clearPairs = findClearTransferPairs(facts.transfers, facts.context, { dismissals })
    .filter((pair) => !view || pair.personIds.length === 0 || pair.personIds.includes(view));
  // Clear pairs are one grouped line on the page, so their findings are
  // counted but not listed one by one.
  const report = runLedgerCheckup(facts, dismissals, {
    view: options.view,
    includeDismissed: options.includeDismissed,
    listedApartIds: new Set(clearPairs.map((pair) => pair.findingId))
  });
  const accountName = (accountId: string) => facts.context.accounts.get(accountId)?.name ?? "an account";
  const clearTransferPairs = clearPairs.length ? {
    firstMonth: clearPairs[0].date.slice(0, 7),
    lastMonth: clearPairs[clearPairs.length - 1].date.slice(0, 7),
    rows: clearPairs.slice(-CLEAR_PAIR_SUMMARY_ROWS).reverse().map((pair) => ({
      date: pair.date,
      amountMinor: pair.amountMinor,
      currency: pair.currency,
      fromAccountName: accountName(pair.fromAccountId),
      toAccountName: accountName(pair.toAccountId)
    }))
  } : null;
  return { ok: true, generatedAt: new Date().toISOString(), ...report, clearTransferPairCount: clearPairs.length, clearTransferPairs };
}
