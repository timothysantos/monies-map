// GET /api/month-plan/spend (DOMAIN.md "Month Spend Plan"): one calendar
// month's plan read for a view and scope: what the month can spend and the
// options for it, what is set aside, left to spend and left to split, the
// everyday categories with their usual, how the month is going (left, per
// day, money against the month), the month-end kept, the pace ("If this
// keeps up", pace-facts.ts unchanged) and the scheduled check's shortfall
// this month (cash timing). Read-only, no AI; not part of any first-screen
// payload. Every read starts at once (one step); only a view the request
// named wrongly reads its plan and funding again.
import { todayInAppTimeZone } from "../../lib/app-calendar";
import { DEFAULT_HOUSEHOLD_ID } from "../app-repository-constants";
import { loadEntriesForMonths } from "../app-repository-entries";
import { loadMonthIncomeRowsForMonths, loadMonthPlanRowsForMonths } from "../app-repository-months";
import { adjustEntriesForView, buildPlanRowsForView, derivePlanRowActuals } from "../month-projection";
import {
  FUNDING_BASES,
  PLAN_MONTHS_AHEAD,
  buildMonthSpendPlan,
  categoryUsuals,
  fundingOptions,
  isMonthKey,
  planReadMonths,
  type FundingBasis,
  type FundingOptions,
  type MonthSpendPlan,
  type PlanPerson,
  type StoredFunding
} from "../month-spend-plan";
import { effectiveScopeForView, filterEntriesForView } from "../person-view-scope";
import { pickScheduledShortfall } from "../reminders/todo-reminders";
import { loadRoutePageContext, readAsRequested } from "../route-context";
import { loadReminderAccounts } from "./reminders";
import { ROUTINE_BANK_ENTRIES_SQL, scheduledShortfalls } from "./reminders-todo";
import { buildPaceForView } from "./repeating-charges";
import { accountRoutineWindowStart, SCHEDULED_BALANCE_MAX_AGE_DAYS, type RoutineEntryRow } from "../account-routines";
import { addDays, addMonths } from "../money-signals/format";
import { lastDayOfMonth as lastDayOfMonthKey } from "../month-wrap-up";
import type { PaceDto } from "./pace-facts";
import type { EntryDto, PersonScope, UpcomingShortfallDto } from "../../types/dto";

export interface CashTimingDto {
  accountId: string;
  accountName: string;
  statementEndDate: string;
  balanceMinor: number;
  payments: UpcomingShortfallDto["payments"];
  firstShortDate: string;
  shortMinor: number;
}

export interface MonthSpendPlanDto extends MonthSpendPlan {
  viewId: string;
  scope: PersonScope;
  today: string;
  fundingOptions: FundingOptions;
  // The months each category's usual averages.
  usualMonths: string[];
  // "If this keeps up", for the month in progress only (else null).
  pace: PaceDto | null;
  // The scheduled check's shortfall in this view due this month, for the
  // month in progress only (else null); it adds no rule of its own.
  cashTiming: CashTimingDto | null;
}

export class MonthSpendPlanRequestError extends Error {
  status = 400;
}

/** The planned month as asked, or a refusal: a month key, at most next month. */
export function checkPlanMonth(month: string, today: string) {
  if (!isMonthKey(month)) {
    throw new MonthSpendPlanRequestError("Give a month as YYYY-MM.");
  }
  if (month > addMonths(today.slice(0, 7), PLAN_MONTHS_AHEAD)) {
    throw new MonthSpendPlanRequestError("A plan can be read up to next month.");
  }
  return month;
}

// "*" so an older table without the additive scope column still reads (its
// rows have no scope).
export const MONTH_PLAN_FUNDING_SQL = `
  SELECT *
  FROM month_plan_funding
  WHERE household_id = ? AND year = ? AND month = ? AND view_id = ?
`;

const isMissingFundingTable = (error: unknown) => /no such table: month_plan_funding/i.test(String((error as Error)?.message ?? error));

/** The funding chosen for a month and view; null when none (or the table is missing). */
export async function loadMonthPlanFunding(db: D1Database, month: string, viewId: string): Promise<StoredFunding | null> {
  try {
    const row = await db.prepare(MONTH_PLAN_FUNDING_SQL)
      .bind(DEFAULT_HOUSEHOLD_ID, Number(month.slice(0, 4)), Number(month.slice(5, 7)), viewId)
      .first<{ basis: string; amount_minor: number; scope?: string | null }>();
    if (!row || !(FUNDING_BASES as readonly string[]).includes(row.basis)) return null;
    return { basis: row.basis as FundingBasis, amountMinor: Number(row.amount_minor), ...(row.scope ? { scope: row.scope } : {}) };
  } catch (error) {
    if (isMissingFundingTable(error)) return null;
    throw error;
  }
}

function viewFacts(entries: EntryDto[], people: PlanPerson[], viewId: string, selectedScope: PersonScope) {
  const visible = filterEntriesForView(adjustEntriesForView(entries, viewId), viewId, effectiveScopeForView(viewId, selectedScope));
  return {
    visible,
    people: viewId === "household" ? people : people.filter((person) => person.id === viewId),
    householdPeople: people,
    earliestEntryDate: entries.reduce<string | null>((earliest, entry) => (!earliest || entry.date < earliest ? entry.date : earliest), null)
  };
}

/**
 * The funding options for a month and view (the save command checks a
 * chosen basis against them). `entries` are the household's over
 * planReadMonths.
 */
export function fundingOptionsFor(input: { month: string; today: string; viewId: string; scope: PersonScope; entries: EntryDto[]; people: PlanPerson[] }) {
  const facts = viewFacts(input.entries, input.people, input.viewId, input.scope);
  return fundingOptions({ month: input.month, today: input.today, people: facts.people, householdPeople: facts.householdPeople, entries: facts.visible, earliestEntryDate: facts.earliestEntryDate });
}

/** The entries and people the funding options read, for the save command. */
export async function loadFundingFacts(db: D1Database, month: string, today: string) {
  const [entries, people] = await Promise.all([
    loadEntriesForMonths(db, planReadMonths(month, today)),
    db.prepare("SELECT id, display_name FROM people WHERE household_id = ? ORDER BY created_at").bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; display_name: string }>()
      .then((result) => result.results.map((row) => ({ id: row.id, name: row.display_name })))
  ]);
  return { entries, people };
}

async function loadCashTiming(db: D1Database, today: string, month: string, viewRead: Promise<string>): Promise<CashTimingDto | null> {
  const [accounts, bankRows, viewId] = await Promise.all([
    loadReminderAccounts(db),
    db.prepare(ROUTINE_BANK_ENTRIES_SQL)
      .bind(DEFAULT_HOUSEHOLD_ID, accountRoutineWindowStart(today), DEFAULT_HOUSEHOLD_ID, addDays(today, -SCHEDULED_BALANCE_MAX_AGE_DAYS))
      .all<RoutineEntryRow>()
      .then((result) => result.results),
    viewRead
  ]);
  const pick = pickScheduledShortfall({ viewId, accounts, upcomingShortfalls: scheduledShortfalls(accounts, bankRows, today) });
  // The check looks 31 days ahead; the plan's line is about this month only.
  if (!pick || pick.shortfall.firstShortDate > lastDayOfMonthKey(month)) return null;
  const { shortfall } = pick;
  return {
    accountId: pick.accountId,
    accountName: pick.account.name,
    statementEndDate: shortfall.statementEndDate,
    balanceMinor: shortfall.balanceMinor,
    payments: shortfall.payments.filter((payment) => payment.dueDate <= lastDayOfMonthKey(month)),
    firstShortDate: shortfall.firstShortDate,
    shortMinor: shortfall.shortMinor
  };
}

export async function buildMonthSpendPlanDto(
  db: D1Database,
  selectedViewId = "household",
  selectedMonth: string,
  selectedScope: PersonScope = "direct_plus_shared",
  today = todayInAppTimeZone()
): Promise<MonthSpendPlanDto> {
  const month = checkPlanMonth(selectedMonth, today);
  const current = month === today.slice(0, 7);
  const contextRead = loadRoutePageContext(db, selectedViewId);
  const viewRead = contextRead.then((context) => context.viewId);
  const [context, planRowsByMonth, incomeRowsByMonth, entries, stored, pace, cashTiming] = await Promise.all([
    contextRead,
    loadMonthPlanRowsForMonths(db, [month]),
    readAsRequested(selectedViewId, viewRead, (view) => loadMonthIncomeRowsForMonths(db, view, [month])),
    loadEntriesForMonths(db, planReadMonths(month, today)),
    readAsRequested(selectedViewId, viewRead, (view) => loadMonthPlanFunding(db, month, view)),
    current ? buildPaceForView(db, selectedViewId, selectedScope, today) : Promise.resolve(null),
    current ? loadCashTiming(db, today, month, viewRead) : Promise.resolve(null)
  ]);
  const { viewId } = context;
  const scope = effectiveScopeForView(viewId, selectedScope);
  const facts = viewFacts(entries, context.household.people.map((person) => ({ id: person.id, name: person.name })), viewId, selectedScope);
  const monthEntries = facts.visible.filter((entry) => entry.date.slice(0, 7) === month);
  const planRows = derivePlanRowActuals(buildPlanRowsForView(planRowsByMonth.get(month) ?? [], viewId), monthEntries, viewId);
  const plannedIncomeMinor = (incomeRowsByMonth.get(month) ?? []).reduce((sum, row) => sum + row.plannedMinor, 0);
  // The usual leaves out entries shaped like this month's dated bills.
  const bills = planRows.filter((row) => row.section === "planned_items" && row.planDate)
    .map((row) => ({ categoryName: row.categoryName, plannedMinor: row.plannedMinor, dueDay: Number(row.planDate!.slice(8, 10)) }));
  const usual = categoryUsuals({ month, today, entries: facts.visible, earliestEntryDate: facts.earliestEntryDate, bills });
  const plan = buildMonthSpendPlan({ month, today, stored, scope, plannedIncomeMinor, planRows, entries: monthEntries, usual: usual.usual });
  return {
    viewId,
    scope,
    today,
    ...plan,
    fundingOptions: fundingOptions({ month, today, people: facts.people, householdPeople: facts.householdPeople, entries: facts.visible, earliestEntryDate: facts.earliestEntryDate }),
    usualMonths: usual.months,
    pace,
    cashTiming
  };
}
