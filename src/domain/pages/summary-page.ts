import { getCurrentMonthKey } from "../../lib/month";
import { buildSummaryPage, buildSummaryRange, loadPlannedSummaryMonthsWithRows } from "../summary-projection";
import { buildSummaryOverPlan } from "../summary-over-plan";
import { adjustEntriesForView } from "../month-projection";
import { effectiveScopeForView, filterEntriesForView } from "../person-view-scope";
import { loadEntriesForMonths } from "../app-repository";
import { loadInvestmentAccountIds } from "../app-repository-entries";
import { sumInvestmentMoves } from "../investment-moves";
import { loadRepairedSummaryMonths } from "../app-repository-snapshots";
import type { PersonScope, SummaryPageDto } from "../../types/dto";
import { loadBankFeesYear } from "./summary-bank-fees";
import { buildSpendChange } from "../summary-spend-change";
import { loadSummarySplitBalances } from "./summary-split-balances";
import {
  loadRoutePageContext,
  resolveEffectiveMonth
} from "../route-context";

// Build the route-owned Summary page DTO from the shell seed and the summary
// range requested by the active route.
export async function buildSummaryPageDto(
  db: D1Database,
  selectedViewId = "household",
  selectedMonth = getCurrentMonthKey(),
  selectedScope: PersonScope = "direct_plus_shared",
  summaryStartMonth?: string,
  summaryEndMonth?: string
): Promise<{ viewId: string; label: string; summaryPage: SummaryPageDto }> {
  const { categories, trackedMonths, viewId, label, personNameById } = await loadRoutePageContext(db, selectedViewId);
  const effectiveSelectedMonth = resolveEffectiveMonth(trackedMonths, selectedMonth);
  const summaryRangeMonths = buildSummaryRange(trackedMonths, summaryStartMonth, summaryEndMonth ?? effectiveSelectedMonth);
  const [summaryMonths, summaryEntries, investmentAccountIds, plannedWithRows, bankFeesYear, splitBalances] = await Promise.all([
    loadRepairedSummaryMonths(db, viewId),
    // Summary shows totals and charts, never an entry's text.
    loadEntriesForMonths(db, summaryRangeMonths, { figuresOnly: true }),
    loadInvestmentAccountIds(db),
    loadPlannedSummaryMonthsWithRows(db, [viewId], summaryRangeMonths),
    // Bank fees this year (Money insights), for the range's last month.
    loadBankFeesYear(db, viewId, effectiveScopeForView(viewId, selectedScope), summaryRangeMonths.at(-1) ?? effectiveSelectedMonth),
    // Each split group's open balance, for the Splits tile.
    loadSummarySplitBalances(db, viewId, personNameById)
  ]);
  // A person view counts only that person's entries in the scope, each at
  // their own amount, the same rule as the stored person month totals.
  const visibleSummaryEntries = filterEntriesForView(
    adjustEntriesForView(summaryEntries, viewId),
    viewId,
    effectiveScopeForView(viewId, selectedScope)
  );

  const plannedSummaryMonthsByView = plannedWithRows.planned;
  // A range nobody named opens on its last month (`focusMonth`): the lead
  // and the over-plan line show that month, the rest keeps the history. A
  // one-month range is its own focus for the over-plan line.
  const isImplicitRange = !summaryStartMonth && !summaryEndMonth;
  const focusMonth = isImplicitRange ? summaryRangeMonths.at(-1) : undefined;
  const overPlanMonth = focusMonth ?? (summaryRangeMonths.length === 1 ? summaryRangeMonths[0] : undefined);
  const overPlan = overPlanMonth
    ? buildSummaryOverPlan(
      overPlanMonth,
      plannedWithRows.planRowsByMonth.get(overPlanMonth) ?? [],
      visibleSummaryEntries,
      viewId
    )
    : undefined;
  const summaryPage = buildSummaryPage(
    viewId,
    visibleSummaryEntries,
    { [viewId]: summaryMonths },
    plannedSummaryMonthsByView,
    categories,
    effectiveSelectedMonth,
    summaryRangeMonths,
    trackedMonths,
    personNameById,
    sumInvestmentMoves(visibleSummaryEntries, summaryEntries, investmentAccountIds),
    // Month by month, so each month of "Earned vs spent by month" is its
    // Month lead (and the Entries figure a row opens).
    summaryRangeMonths.flatMap((month) => {
      const moves = sumInvestmentMoves(
        visibleSummaryEntries.filter((entry) => entry.date.slice(0, 7) === month),
        summaryEntries,
        investmentAccountIds
      );
      return moves ? [{ month, ...moves }] : [];
    })
  );
  // The Spending Mix note: the range against the months before it, from the
  // stored month totals already loaded (nothing is read for it).
  const spendChange = buildSpendChange(summaryRangeMonths, summaryPage.months, summaryMonths, getCurrentMonthKey());
  return {
    viewId,
    label,
    // Left out when the year has no fee at all, so most pages do not grow.
    summaryPage: {
      ...summaryPage,
      ...(bankFeesYear && (bankFeesYear.parts.length || bankFeesYear.refundedParts.length) ? { bankFeesYear } : {}),
      ...(spendChange ? { spendChange } : {}),
      ...(splitBalances.length ? { splitBalances } : {}),
      ...(focusMonth ? { focusMonth } : {}),
      ...(overPlan ? { overPlan } : {})
    }
  };
}
