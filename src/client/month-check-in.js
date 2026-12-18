// Month's Money insights (the money check-in in code), built in one place for
// the classic Month panel and for the new look's Month page (owner decision,
// 2026-12-18; design.md "New look", "Page insights"). Pure: the panel and the
// new look hand in what they hold, so the classic panel's check-in is the
// same object it always built.

import { buildMonthSignals, monthCalmLines, MONTH_TRIVIA_ROTATION } from "../domain/money-signals/month-signals";
import { withoutPlanSignals } from "../domain/money-signals/plan-signals";
import { checkInMemoryKey } from "./checkin-visit-memory";

/**
 * The Month page's check-in for a view, month and scope.
 * @param {{ view: any, isSimple: boolean, clock: { today: string, nowMs: number }, entries: any[], planSections: any[], incomeRows: any[], summary: any, pace: any, formatMoney: (minor: number) => string }} input
 */
export function buildMonthCheckIn({ view, isSimple, clock, entries, planSections, incomeRows, summary, pace, formatMoney }) {
  return {
    memoryKey: checkInMemoryKey("month", view.id),
    contextKey: `${view.monthPage.month}|${view.monthPage.selectedScope}${isSimple ? "|simple" : ""}`,
    // Simple shows no plan, so it leaves out the insights about the plan.
    signals: (isSimple ? withoutPlanSignals : (signals) => signals)(buildMonthSignals({
      audience: view.id === "household" ? "household" : "person",
      viewLabel: view.label,
      month: view.monthPage.month,
      today: clock.today,
      entries,
      planSections,
      incomeRows,
      summary,
      accountPills: view.accountPills,
      formatMoney,
      pace
    })),
    page: "month",
    period: view.monthPage.month,
    triviaRotation: MONTH_TRIVIA_ROTATION,
    calmLines: monthCalmLines(view.monthPage.month),
    alsoLabel: "Also this month",
    clock,
    // Wallet health arrives beside the month page; until it does, nothing
    // may be called sorted from a partial picture.
    ready: Array.isArray(view.accountPills)
  };
}

/** The month's summary row from the Summary page the shell already holds. */
export function selectedMonthSummaryOf(view) {
  return view.summaryPage?.months?.find((month) => month.month === view.monthPage.month) ?? null;
}

/**
 * Entries narrowed the way Month's figures and actions open them: the view,
 * month and scope, then named entries, or a category (and type).
 * @returns {{ pathname: string, search: string }}
 */
export function monthEntriesLocation(view, { categoryName = undefined, entryIds = [], entryType = "", month = undefined } = {}) {
  const next = new URLSearchParams();
  next.set("view", view.id);
  next.set("month", month ?? view.monthPage.month);
  next.set("scope", view.monthPage.selectedScope);
  next.set("entries_scope", view.monthPage.selectedScope);

  if (view.id !== "household") {
    next.set("entry_person", view.label);
  }

  if (entryIds.length) {
    entryIds.forEach((entryId) => next.append("entry_id", entryId));
  } else {
    // The wrap-up's "Left in Other" names both: expenses in Other.
    if (entryType) {
      next.set("entry_type", entryType);
    }
    if (categoryName) {
      next.set("entry_category", categoryName);
    }
  }

  return {
    pathname: "/entries",
    search: `?${next.toString()}`
  };
}

/**
 * Where a Month check-in action goes: the imports page or Entries
 * narrowed, or null for an action Month does not take.
 * @returns {string | { pathname: string, search: string } | null}
 */
export function monthCheckInActionTarget(view, action) {
  if (action.id === "review-statement") return "/imports";
  if (action.id === "show-entries") return monthEntriesLocation(view, { entryIds: action.entryIds ?? [], month: action.month });
  if (action.id === "open-category") return monthEntriesLocation(view, { categoryName: action.categoryName });
  return null;
}
