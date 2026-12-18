// The month wrap-up (DOMAIN.md "Month Wrap-up"): one calm checklist on the
// Month page that helps close a month. It adds no rule of its own about
// money: every check reads an existing projection (What changed, the Import
// inbox's expected statements, the Splits balance, the "Usually shared"
// rule, the plan variance, the monthly note) and says whether something is
// left to do. Whether the month is done is month-done.ts's rule, the one To
// do reads too. Derived: nothing records a month as closed, and nothing
// here predicts.
//
// Pure and small, so the server projection (month-wrap-up-projection.ts)
// and the lazy Month card share it.
import { budgetLinesOverPlan } from "./money-signals/month-signals";
import { daysInMonth } from "./money-signals/format";
import type { MonthWrapUpDto } from "../types/dto";

export const MONTH_WRAP_UP_CONFIG = Object.freeze({
  // The month in progress shows its wrap-up in its last this-many days.
  lastDaysOfMonth: 3,
  // The "What changed" rows the card lists before "See all".
  changedRows: 3,
  // Split balances it names, biggest first.
  splitBalances: 3
});

/** The month's last day, "2026-10-31". */
export function lastDayOfMonth(month: string) {
  return `${month}-${String(daysInMonth(month)).padStart(2, "0")}`;
}

/**
 * Whether a month can be wrapped up today: a month that has ended, or the
 * month in progress in its last few days. Never a future month.
 */
export function monthWrapUpIsOpen(month: string, today: string) {
  const current = today.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > current) {
    return false;
  }
  if (month < current) {
    return true;
  }
  return Number(today.slice(8, 10)) > daysInMonth(month) - MONTH_WRAP_UP_CONFIG.lastDaysOfMonth;
}

/** The day the month is read up to: its last day, or today in the month in progress. */
export function monthWrapUpEndDate(month: string, today: string) {
  const last = lastDayOfMonth(month);
  return today < last ? today : last;
}

export type MonthWrapUpCheckId = "other" | "estimates" | "statements" | "splits" | "plan" | "note";

interface PlanRowFacts {
  id: string;
  label?: string;
  categoryName?: string;
  plannedMinor: number;
  actualMinor: number;
}

export interface MonthWrapUpCheck {
  id: MonthWrapUpCheckId;
  done: boolean;
  // Information, not a blocker (month-done.ts): the monthly note and Over
  // plan. Never counted in "N of M checks done", never a box to tick.
  optional?: boolean;
}

export interface MonthWrapUpPlanLine {
  id: string;
  name: string;
  plannedMinor: number;
  actualMinor: number;
  overMinor: number;
}

export interface MonthWrapUpChecks {
  checks: MonthWrapUpCheck[];
  // The category budgets over plan (the plan check's lines), furthest first.
  overPlan: MonthWrapUpPlanLine[];
  // Whether the month has a plan at all (a category budget with an amount).
  hasPlan: boolean;
  // The blockers passed, out of `blockerCount`.
  doneCount: number;
  blockerCount: number;
  // The month is done (month-done.ts): the card folds to one line, with the
  // information still worth saying under it.
  wrappedUp: boolean;
}

/**
 * The checklist: the server's facts plus the two the Month page already
 * holds (its plan sections and its note). The blockers (statements, Other,
 * estimates, Splits) are ticked or not by the one done rule
 * (month-done.ts), which the server already ran (`wrapUp.done`); the plan
 * and the note are information (`optional`). A check that cannot apply is
 * left out (no statement accounts in the view, no plan for the month).
 * "What changed" is information, not a check.
 */
export function buildMonthWrapUpChecks(input: {
  wrapUp: Pick<MonthWrapUpDto, "other" | "estimates" | "statements" | "splits" | "done">;
  planSections: Array<{ key: string; rows?: PlanRowFacts[] }>;
  monthNote: string | null | undefined;
}): MonthWrapUpChecks {
  const { wrapUp } = input;
  const hasPlan = input.planSections.some((section) => section.key === "budget_buckets" && (section.rows ?? []).some((row) => row.plannedMinor > 0));
  const overPlan = budgetLinesOverPlan(input.planSections).map((row) => ({
    id: row.id,
    name: row.label || row.categoryName || "",
    plannedMinor: row.plannedMinor,
    actualMinor: row.actualMinor,
    overMinor: row.actualMinor - row.plannedMinor
  }));
  // An answer from before the done rule (an old cached one) reads its own
  // facts and is never wrapped up.
  const left = new Set<string>(wrapUp.done?.left ?? [
    ...(wrapUp.other.ids.length ? ["other"] : []),
    ...(wrapUp.estimates.ids.length ? ["estimates"] : []),
    ...(wrapUp.statements.missing.length ? ["statements"] : []),
    ...(wrapUp.splits.balances.length ? ["splits"] : [])
  ]);
  const checks: MonthWrapUpCheck[] = [
    { id: "other", done: !left.has("other") },
    { id: "estimates", done: !left.has("estimates") }
  ];
  if (wrapUp.statements.accountCount > 0) {
    checks.push({ id: "statements", done: !left.has("statements") });
  }
  checks.push({ id: "splits", done: !left.has("splits") });
  if (hasPlan) {
    checks.push({ id: "plan", done: overPlan.length === 0, optional: true });
  }
  checks.push({ id: "note", done: Boolean(String(input.monthNote ?? "").trim()), optional: true });
  const blockers = checks.filter((check) => !check.optional);
  const doneCount = blockers.filter((check) => check.done).length;
  return { checks, overPlan, hasPlan, doneCount, blockerCount: blockers.length, wrappedUp: Boolean(wrapUp.done?.done) };
}
