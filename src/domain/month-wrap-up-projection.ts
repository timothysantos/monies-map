// GET /api/month-wrap-up (DOMAIN.md "Month Wrap-up"): the facts the Month
// page's wrap-up card needs that the Month page does not already carry.
// Read-only, no AI, not part of any first-screen payload: the card asks for
// it once the Month page is usable. Every fact comes from an existing
// projection, never a rule of its own:
// - What changed: the "What changed" card's rows for the month
//   (summary-changed.ts over loadUsualEntries, the one date-window read
//   Ask's "What changed?" uses), the biggest few;
// - Other and estimates: the view's expenses of the month in that read, and
//   the month's foreign currency estimates still provisional (one read,
//   bounded by the month);
// - Statements: the Import inbox's plan of expected statements
//   (import-inbox.ts), over a light account read grouped in SQL;
// - Splits: the Splits tile's balances (summary-split-balances.ts, grouped
//   in SQL) and the "Usually shared" sweep (pages/usually-shared.ts) over
//   the month's days.
// The plan and the monthly note are on the Month page already, so they are
// not sent twice (month-wrap-up.ts reads them on the page).
import { todayInAppTimeZone } from "../lib/app-calendar";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { loadImportBatches } from "./app-repository-import-history";
import { loadUsualEntries } from "./pages/ask-usual";
import { loadSummarySplitBalances } from "./pages/summary-split-balances";
import { buildUsuallySharedDto } from "./pages/usually-shared";
import { buildImportInbox } from "./import-inbox";
import { MONTH_WRAP_UP_CONFIG, lastDayOfMonth, monthWrapUpEndDate, monthWrapUpIsOpen } from "./month-wrap-up";
import { isLeftInOther, MONTH_ESTIMATES_SQL, monthDoneState, monthHasEnded, statementAccountCountsFor } from "./month-done";
import { buildSplitsFacts, loadSplitRecords } from "./pages/reminders";
import { openSplitsAsOf } from "./reminders/splits-reminders";
import type { ReminderSplitsFacts } from "./reminders/facts";
import { addMonths } from "./money-signals/format";
import { effectiveScopeForView } from "./person-view-scope";
import { loadRoutePageContext } from "./route-context";
import { splitBalanceWords } from "./splits-projection";
import { buildSummaryChanged } from "./summary-changed";
import type { UsualEntry } from "./ask-usual";
import type {
  AccountDto,
  ImportBatchDto,
  MonthWrapUpChangedRowDto,
  MonthWrapUpDto,
  MonthWrapUpSplitBalanceDto,
  PersonScope,
  SummarySplitBalanceDto,
  UsuallySharedGroupDto
} from "../types/dto";

export interface MonthWrapUpFacts {
  viewId: string;
  scope: PersonScope;
  month: string;
  today: string;
  // The view's spending and money-in entries of the month and the 6 before
  // (loadUsualEntries).
  entries: UsualEntry[];
  // The same, read as Direct + Shared, when the page's scope is another:
  // the done rule's Other and estimates always count Direct + Shared, as To
  // do does, so the two never disagree (month-done.ts). Absent: `entries`.
  doneEntries?: UsualEntry[];
  // Ids of the month's foreign currency estimates no statement has confirmed.
  estimateIds: string[];
  // The view's active bank and card accounts, as the Import inbox reads them.
  statementAccounts: StatementAccount[];
  recentImports: ImportBatchDto[];
  splitBalances: SummarySplitBalanceDto[];
  personNameById: Record<string, string>;
  usuallyShared: UsuallySharedGroupDto[];
  // The household's people in order (the first two are the settle-up pair)
  // and Splits as To do reads them, for the "splits" blocker. Absent: the
  // blocker reads the balances above.
  people?: Array<{ id: string; name: string }>;
  splitsFacts?: ReminderSplitsFacts;
}

const inMonth = (month: string) => (entry: { date: string }) => entry.date.slice(0, 7) === month;
const total = (entries: UsualEntry[]) => entries.reduce((sum, entry) => sum + entry.amountMinor, 0);

/** The wrap-up for a month, or null when it cannot be wrapped up or has no entries. */
export function buildMonthWrapUp(facts: MonthWrapUpFacts): MonthWrapUpDto | null {
  const { month, today, viewId } = facts;
  const monthEntries = facts.entries.filter(inMonth(month));
  if (!monthWrapUpIsOpen(month, today) || !monthEntries.length) {
    return null;
  }
  const end = monthWrapUpEndDate(month, today);

  // What changed: the card's own rows for the month (the whole month against
  // the month before, or up to today in the month in progress), the biggest
  // few, in the card's order.
  const card = buildSummaryChanged({ viewId, scope: facts.scope, today: end, entries: facts.entries });
  const biggest = new Set([...(card?.rows ?? [])]
    .sort((left, right) => Math.abs(right.diffMinor) - Math.abs(left.diffMinor) || left.category.localeCompare(right.category))
    .slice(0, MONTH_WRAP_UP_CONFIG.changedRows)
    .map((row) => row.category));
  const changedRows: MonthWrapUpChangedRowDto[] = (card?.rows ?? [])
    .filter((row) => biggest.has(row.category))
    .map((row) => ({ category: row.category, direction: row.direction, diffMinor: row.diffMinor, amountMinor: row.amountMinor, ids: row.ids }));

  // Other and estimates: the rows show the page's scope, so each openable
  // figure equals what View entries lists in that scope, to the cent
  // (design.md "Openable figures"). The done rule counts them as Direct +
  // Shared whatever the page shows, as To do does (month-done.ts); when the
  // two counts differ the row also says how many the rule counts.
  const estimateIds = new Set(facts.estimateIds);
  const expensesOf = (entries: UsualEntry[]) => entries.filter(inMonth(month)).filter((entry) => entry.entryType === "expense");
  const expenses = expensesOf(facts.entries);
  const other = expenses.filter(isLeftInOther);
  const estimates = expenses.filter((entry) => estimateIds.has(entry.id));
  const doneExpenses = facts.doneEntries ? expensesOf(facts.doneEntries) : expenses;
  const doneOtherCount = doneExpenses.filter(isLeftInOther).length;
  const doneEstimateCount = doneExpenses.filter((entry) => estimateIds.has(entry.id)).length;

  // Statements: the Import inbox's expected statements for this month. For
  // the month in progress the inbox is asked as on the 1st of the next
  // month, when this month's statements become the ones it expects (each
  // counted from the 1st, whatever day it closes). A past month is asked as
  // today, so it agrees with the Import inbox: a statement not out yet is
  // not missing.
  const inProgress = month >= today.slice(0, 7);
  const inboxNow = new Date(`${inProgress ? `${addMonths(month, 1)}-01` : today}T00:00:00Z`);
  const inbox = buildImportInbox({
    accounts: facts.statementAccounts,
    recentImports: facts.recentImports,
    pendingSplitMatchCount: 0,
    now: inboxNow,
    statementDue: inProgress ? "month_after" : "expected_date"
  });
  // Only the accounts the done rule counts for this month (statements, and
  // the first of them for this month or before); a statement the Import
  // inbox expects is missing, and so is a gap: a later statement is in and
  // this month's never was, so it is out and was not brought in.
  const firstOf = (account: StatementAccount) => account.firstCheckpointMonth ?? account.latestCheckpointMonth;
  const counted = facts.statementAccounts.filter((account) => statementAccountCountsFor(firstOf(account), month));
  const countedNames = new Set(counted.map((account) => account.name));
  // (hasMonthStatement is the read's; facts built by hand give the latest month.)
  const withoutMonth = counted.filter((account) => !(account.hasMonthStatement ?? account.latestCheckpointMonth === month));
  const isGap = (account: StatementAccount) => String(account.latestCheckpointMonth) > month;
  const inboxMissing = inbox.reviewQueue
    .filter((file) => file.sourceType === "pdf_statement" && file.periodMonth === month && countedNames.has(file.accountName))
    .map((file) => ({ id: file.id, name: file.accountName }));
  const inboxNames = new Set(inboxMissing.map((file) => file.name));
  const missing = [
    ...inboxMissing,
    ...withoutMonth.filter((account) => isGap(account) && !inboxNames.has(account.name)).map((account) => ({ id: `${account.id}:${month}:statement`, name: account.name }))
  ];

  // Splits: what is owed right now, biggest first. The household view names
  // both people ("Ethan owes Serene"): splitBalanceWords names them for a
  // view that is neither person.
  const balances: MonthWrapUpSplitBalanceDto[] = facts.splitBalances
    .filter((balance) => balance.balanceMinor !== 0)
    .slice(0, MONTH_WRAP_UP_CONFIG.splitBalances)
    .map((balance) => ({
      id: balance.id,
      name: balance.name,
      currency: balance.currency,
      balanceMinor: balance.balanceMinor,
      owes: viewId === "household" ? splitBalanceWords(balance.balanceMinor, "", facts.personNameById) : balance.owes,
      direction: viewId === "household" ? "between" : balance.balanceMinor > 0 ? "owed_to_you" : "you_owe"
    }));
  // The month's entries the "Usually shared" rule would put on Splits; a
  // person sees their own (the entries their view lists).
  const usuallySharedIds = facts.usuallyShared
    .flatMap((group) => group.entries)
    .filter((entry) => entry.date.slice(0, 7) === month && entry.date <= end && (viewId === "household" || entry.ownerPersonId === viewId))
    .map((entry) => entry.id)
    .sort();

  // Done or not (month-done.ts, the rule To do reads too). A counted
  // account is in for the month only once it has the month's statement; for
  // a month that has ended, one with nothing after this month yet that the
  // Import inbox does not expect is named as waiting (not out from the bank).
  const ended = monthHasEnded(month, today);
  const missingNames = new Set(missing.map((file) => file.name));
  const waiting = ended ? withoutMonth.filter((account) => !missingNames.has(account.name)).map((account) => ({ id: account.id, name: account.name })) : [];
  const splitsOpenCount = facts.splitsFacts && facts.people
    ? openSplitsAsOf({ today, viewId, people: facts.people, splits: facts.splitsFacts }, lastDayOfMonth(month)).total
    : balances.length;
  const done = monthDoneState({
    month,
    today,
    statementAccountCount: counted.length,
    statementsMissingCount: withoutMonth.length,
    otherCount: doneOtherCount,
    estimateCount: doneEstimateCount,
    splitsOpenCount
  });

  return {
    viewId,
    scope: facts.scope,
    month,
    changed: changedRows.length && card ? { baseMonth: card.baseMonth, rowCount: card.rows.length, rows: changedRows } : null,
    other: { ids: other.map((entry) => entry.id).sort(), amountMinor: total(other), ...(doneOtherCount !== other.length ? { allScopesCount: doneOtherCount } : {}) },
    estimates: { ids: estimates.map((entry) => entry.id).sort(), amountMinor: total(estimates), ...(doneEstimateCount !== estimates.length ? { allScopesCount: doneEstimateCount } : {}) },
    statements: { accountCount: counted.length, missing, ...(waiting.length ? { waiting } : {}) },
    splits: { balances, usuallySharedIds },
    done
  };
}

const WRAP_UP_RECENT_IMPORTS = 30;

// The month's foreign currency estimates still waiting for their statement
// (DOMAIN.md "Foreign Currency Estimate"): bounded by the month. One read
// with To do (month-done.ts).
export const WRAP_UP_ESTIMATES_SQL = MONTH_ESTIMATES_SQL;

// The active bank and card accounts with their latest statement month,
// grouped in SQL: all the Import inbox's statement plan reads of an account.
export const WRAP_UP_ACCOUNTS_SQL = `
  SELECT accounts.id, accounts.account_name, accounts.account_kind, accounts.is_joint, accounts.owner_person_id,
    institutions.name AS institution_name, people.display_name AS owner_name,
    (SELECT MAX(checkpoints.checkpoint_month) FROM account_balance_checkpoints AS checkpoints
      WHERE checkpoints.household_id = accounts.household_id AND checkpoints.account_id = accounts.id) AS latest_checkpoint_month,
    (SELECT MIN(checkpoints.checkpoint_month) FROM account_balance_checkpoints AS checkpoints
      WHERE checkpoints.household_id = accounts.household_id AND checkpoints.account_id = accounts.id) AS first_checkpoint_month,
    EXISTS (SELECT 1 FROM account_balance_checkpoints AS checkpoints
      WHERE checkpoints.household_id = accounts.household_id AND checkpoints.account_id = accounts.id
        AND checkpoints.checkpoint_month = ?) AS has_month_statement
  FROM accounts
  INNER JOIN institutions ON institutions.id = accounts.institution_id
  LEFT JOIN people ON people.id = accounts.owner_person_id
  WHERE accounts.household_id = ? AND accounts.is_active = 1 AND accounts.account_kind IN ('bank', 'credit_card')
`;

interface AccountRow {
  id: string;
  account_name: string;
  account_kind: string;
  is_joint: number;
  owner_person_id: string | null;
  institution_name: string;
  owner_name: string | null;
  latest_checkpoint_month: string | null;
  has_month_statement: number;
  first_checkpoint_month: string | null;
}

type StatementAccount = AccountDto & { hasMonthStatement?: boolean; firstCheckpointMonth?: string };

// A person sees the accounts they own and joint ones, as reminders do.
async function loadStatementAccounts(db: D1Database, viewId: string, month: string): Promise<StatementAccount[]> {
  const result = await db.prepare(WRAP_UP_ACCOUNTS_SQL).bind(month, DEFAULT_HOUSEHOLD_ID).all<AccountRow>();
  return result.results
    .filter((row) => viewId === "household" || row.is_joint === 1 || row.owner_person_id === viewId)
    .map((row) => ({
      id: row.id,
      institutionId: "",
      ownerPersonId: row.owner_person_id ?? undefined,
      name: row.account_name,
      institution: row.institution_name,
      kind: row.account_kind,
      ownerLabel: row.owner_name ?? "Shared",
      currency: "",
      isJoint: row.is_joint === 1,
      isActive: true,
      latestCheckpointMonth: row.latest_checkpoint_month ?? undefined,
      hasMonthStatement: row.has_month_statement === 1,
      firstCheckpointMonth: row.first_checkpoint_month ?? undefined
    }));
}

/** The wrap-up DTO for one view, scope and month. */
export async function buildMonthWrapUpDto(
  db: D1Database,
  selectedViewId = "household",
  selectedScope: PersonScope = "direct_plus_shared",
  month = "",
  today = todayInAppTimeZone()
): Promise<{ wrapUp: MonthWrapUpDto | null }> {
  if (!monthWrapUpIsOpen(month, today)) {
    return { wrapUp: null };
  }
  const end = monthWrapUpEndDate(month, today);
  const { viewId, personNameById, household } = await loadRoutePageContext(db, selectedViewId);
  const scope = effectiveScopeForView(viewId, selectedScope);
  // Every read starts at once: none needs another's answer.
  const [entries, doneEntries, estimates, statementAccounts, recentImports, splitBalances, usuallyShared, splitRecords] = await Promise.all([
    loadUsualEntries(db, viewId, scope, month),
    // The done rule counts Direct + Shared (as To do does): a second read only
    // when the page shows another scope.
    scope === "direct_plus_shared" ? Promise.resolve(undefined) : loadUsualEntries(db, viewId, "direct_plus_shared", month),
    db.prepare(WRAP_UP_ESTIMATES_SQL).bind(DEFAULT_HOUSEHOLD_ID, `${month}-01`, end).all<{ id: string }>(),
    loadStatementAccounts(db, viewId, month),
    // The latest imports only: the inbox reads them for statements one PDF
    // shares between accounts, and the newest such statement wins.
    loadImportBatches(db, { includeOverlapDetails: false, limit: WRAP_UP_RECENT_IMPORTS }),
    loadSummarySplitBalances(db, viewId, personNameById),
    // The sweep reads back from the month's end over its days.
    buildUsuallySharedDto(db, { today: end, days: Math.max(1, Number(end.slice(8, 10)) - 1) }),
    // Splits as To do reads them, so both say the same about "splits".
    loadSplitRecords(db)
  ]);
  const people = household.people.map((person) => ({ id: person.id, name: person.name }));
  return {
    wrapUp: buildMonthWrapUp({
      viewId,
      scope,
      month,
      today,
      entries,
      doneEntries,
      estimateIds: estimates.results.map((row) => row.id),
      statementAccounts,
      recentImports,
      splitBalances,
      personNameById,
      usuallyShared: usuallyShared.groups,
      people,
      splitsFacts: buildSplitsFacts(viewId, people, splitRecords)
    })
  };
}
