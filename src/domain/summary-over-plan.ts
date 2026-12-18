import { budgetLinesOverPlan } from "./money-signals/month-signals";
import { buildPlanRowsForView, derivePlanRowActuals } from "./month-projection";
import type { EntryDto, MonthPlanRowDto, SummaryOverPlanDto } from "../types/dto";

// The categories over plan under the Summary lead (design.md "Summary lead",
// "Over plan"): when Summary shows one month, the (at most 3) category
// budgets furthest over their plan, by the one rule the "category over plan"
// insight and the Month wrap-up read (budgetLinesOverPlan), with the Month
// page's own actuals (derivePlanRowActuals over the view's entries). Left
// out (undefined) for a range of several months, a month with no plan, or
// nothing over plan, so most pages do not grow.
export const SUMMARY_OVER_PLAN_LIMIT = 3;

export function buildSummaryOverPlan(
  rangeMonths: string[],
  planRows: MonthPlanRowDto[],
  visibleEntries: EntryDto[],
  viewId: string
): SummaryOverPlanDto[] | undefined {
  if (rangeMonths.length !== 1) {
    return undefined;
  }
  const month = rangeMonths[0];
  const rows = derivePlanRowActuals(
    buildPlanRowsForView(planRows, viewId),
    visibleEntries.filter((entry) => entry.date.slice(0, 7) === month),
    viewId
  );
  const over = budgetLinesOverPlan([{ key: "budget_buckets", rows: rows.filter((row) => row.section === "budget_buckets") }])
    .slice(0, SUMMARY_OVER_PLAN_LIMIT)
    .map((row) => ({
      id: row.id,
      name: row.label || row.categoryName || "",
      plannedMinor: row.plannedMinor,
      actualMinor: row.actualMinor
    }));
  return over.length ? over : undefined;
}
