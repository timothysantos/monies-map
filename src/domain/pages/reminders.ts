import { todayInAppTimeZone } from "../../lib/app-calendar";
import { loadEntries } from "../app-repository-entries";
import { DEFAULT_HOUSEHOLD_ID } from "../app-repository-constants";
import { loadSplitExpenses, loadSplitGroups, loadSplitSettlementCheckpoints, loadSplitSettlements } from "../app-repository-splits";
import { cardBillWindowStart, type CardBillTransactionRow } from "../card-bill-projection";
import { adjustEntriesForView } from "../month-projection";
import { filterEntriesForView } from "../person-view-scope";
import { findHouseholdRepeating } from "./repeating-charges";
import type { RepeatingChargesResult } from "../repeating-charges";
import { buildReminders } from "../reminders/build-reminders";
import type { ReminderAccount, ReminderChargeRow, ReminderInputs, ReminderSplitGroup, ReminderSplitsFacts } from "../reminders/facts";
import { monthsWithAllStatements } from "../reminders/month-close-reminder";
import { REMINDERS_MAX } from "../reminders/thresholds";
import { isLeftInOther, MONTH_ESTIMATES_SQL } from "../month-done";
import { lastDayOfMonth } from "../month-wrap-up";
import { readAsRequested, resolvePageViewId } from "../route-context";
import { buildSplitsPage } from "../splits-projection";
import { loadTaxReliefsYear } from "./tax-reliefs";
import type { RemindersDto } from "../../types/dto";
import { loadWaitingTapsForView } from "../waiting-taps-projection";
import { loadUndescribedQuickEntries } from "../app-repository-cash-entries";
import { loadTodoFacts } from "./reminders-todo";

// The read-only reminders projection for one view (GET /api/reminders,
// DOMAIN.md "Reminder"), shown as To do at the top of Ask. It reads existing
// tables only (statement checkpoints, card payments, the repeating charges,
// Splits, the last complete month's entries and estimates, and the To do reads in
// reminders-todo.ts) and leaves every decision to the pure rules in
// src/domain/reminders/. It writes nothing, calls no model and is not part
// of any page or first-screen payload.
export async function buildRemindersDto(
  db: D1Database,
  selectedViewId = "household",
  today = todayInAppTimeZone()
): Promise<RemindersDto> {
  // Only the people: the app shell's context also reads categories and every
  // tracked month, which no reminder needs.
  // Every read starts at once; only the month close waits, for the people
  // and the accounts. The split records need no view (the people only pick
  // whose side the balances are), and the waiting taps start with the view
  // as requested, read again only when it is not a person here.
  const peopleRead = loadPeople(db);
  const accountsRead = loadReminderAccounts(db);
  const viewRead = peopleRead.then((list) => resolvePageViewId(selectedViewId, list));
  const splitRecordsRead = loadSplitRecords(db);
  const [people, accounts, cardPayments, charges, splits, monthClose, taxRelief, waitingTaps, quickWords, todo] = await Promise.all([
    peopleRead,
    accountsRead,
    loadCardPayments(db, today),
    // "Not a subscription or bill" keeps a series off the list, so the price
    // change reminder never reads it.
    findHouseholdRepeating(db, today, accountsRead.then((list) => Object.fromEntries(list.map((account) => [account.id, account.latestDate ?? ""])))).then(seriesCharges),
    Promise.all([peopleRead, viewRead, splitRecordsRead]).then(([list, view, records]) => buildSplitsFacts(view, list, records)),
    // Statements first: a month's entries and note are read only for a
    // month whose statements are all in (the only one a card can show for).
    Promise.all([peopleRead, accountsRead]).then(([list, accountList]) => {
      const view = resolvePageViewId(selectedViewId, list);
      return loadMonthCloseFacts(db, view, monthsWithAllStatements({ today, accounts: accountList, viewId: view }));
    }),
    // Tax relief room is a December reminder: no read in any other month.
    today.slice(5, 7) === "12" ? loadTaxReliefsYear(db, today).then((loaded) => loaded.reliefs) : Promise.resolve(undefined),
    // Apple Pay taps waiting for their amount (none when the table is missing),
    // counted for "Waiting on the bank".
    readAsRequested(selectedViewId, viewRead, (view) => loadWaitingTapsForView(db, view)),
    // Quick payments still waiting for a few words (the last few days only).
    loadUndescribedQuickEntries(db, { today }),
    // To do: Needs fixing, waiting files, split links, category suggestions.
    loadTodoFacts(db, today, { accounts: accountsRead, people: peopleRead, viewId: viewRead, splitRecords: splitRecordsRead })
  ]);
  const viewId = resolvePageViewId(selectedViewId, people);
  const inputs: ReminderInputs = {
    today, viewId, people: people, accounts, cardPayments, charges, splits, monthClose,
    taxRelief,
    quickWords,
    ...todo
  };
  const todoIncomplete = todo.incomplete;
  // A payment waiting for its amount is not a To do (the bank file fills it
  // in): it is only counted, for the one muted line.
  return {
    viewId,
    today,
    reminders: buildReminders(inputs).slice(0, REMINDERS_MAX),
    waitingOnBankCount: waitingTaps.length,
    ...(todoIncomplete ? { todoIncomplete: true } : {})
  };
}

async function loadPeople(db: D1Database) {
  const result = await db.prepare("SELECT id, display_name FROM people WHERE household_id = ? ORDER BY created_at")
    .bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; display_name: string }>();
  return result.results.map((row) => ({ id: row.id, name: row.display_name }));
}

// The reads, exported so a test can check each is answered from an index.
// Each account's latest entry date rides along for the repeating charge
// rules ("not seen since" waits for the account's later entries).
export const REMINDER_ACCOUNTS_SQL = `
  SELECT id, account_name, account_kind, currency, is_active, is_joint, owner_person_id,
    (SELECT MAX(transaction_date) FROM transactions WHERE transactions.account_id = accounts.id) AS latest_date
  FROM accounts
  WHERE household_id = ?
`;
export const REMINDER_CHECKPOINTS_SQL = `
  SELECT account_id, checkpoint_month, statement_end_date, statement_balance_minor, payment_due_date, minimum_payment_minor
  FROM account_balance_checkpoints
  WHERE household_id = ?
`;
export const CARD_PAYMENTS_SQL = `
  SELECT transactions.id, transactions.account_id, transactions.transaction_date, transactions.post_date,
    transactions.description, transactions.amount_minor, transactions.entry_type, transactions.transfer_direction
  FROM transactions
  INNER JOIN accounts ON accounts.id = transactions.account_id
  WHERE transactions.household_id = ?
    AND accounts.account_kind = 'credit_card'
    AND transactions.entry_type = 'transfer'
    AND transactions.transfer_direction = 'in'
    AND transactions.transaction_date >= ?
`;
// Active-or-not accounts with their statement checkpoints, without the
// all-time balance work the wallet pills do: a reminder reads only what each
// statement says.
export async function loadReminderAccounts(db: D1Database): Promise<ReminderAccount[]> {
  const [accounts, checkpoints] = await Promise.all([
    db.prepare(REMINDER_ACCOUNTS_SQL).bind(DEFAULT_HOUSEHOLD_ID).all<{
      id: string; account_name: string; account_kind: string; currency: string;
      is_active: number; is_joint: number; owner_person_id: string | null; latest_date: string | null;
    }>(),
    db.prepare(REMINDER_CHECKPOINTS_SQL).bind(DEFAULT_HOUSEHOLD_ID).all<{
      account_id: string; checkpoint_month: string; statement_end_date: string | null;
      statement_balance_minor: number; payment_due_date: string | null; minimum_payment_minor: number | null;
    }>()
  ]);
  const byAccount = new Map<string, ReminderAccount["checkpoints"]>();
  for (const row of checkpoints.results) {
    const list = byAccount.get(row.account_id) ?? [];
    list.push({
      month: row.checkpoint_month,
      statementEndDate: row.statement_end_date ?? undefined,
      statementBalanceMinor: row.statement_balance_minor,
      paymentDueDate: row.payment_due_date ?? undefined,
      minimumPaymentMinor: row.minimum_payment_minor ?? undefined
    });
    byAccount.set(row.account_id, list);
  }
  return accounts.results.map((row) => ({
    id: row.id,
    name: row.account_name,
    kind: row.account_kind,
    currency: row.currency,
    isActive: row.is_active === 1,
    isJoint: row.is_joint === 1,
    ownerPersonId: row.owner_person_id ?? undefined,
    latestDate: row.latest_date ?? undefined,
    checkpoints: byAccount.get(row.id) ?? []
  }));
}

// Payments towards a card bill are transfers into the card; nothing else on
// a card is read here.
async function loadCardPayments(db: D1Database, today: string): Promise<CardBillTransactionRow[]> {
  const result = await db.prepare(CARD_PAYMENTS_SQL).bind(DEFAULT_HOUSEHOLD_ID, cardBillWindowStart(today)).all<CardBillTransactionRow>();
  return result.results;
}

// The charges of every listed repeating series (DOMAIN.md "Repeating
// Charge", any category, expenses only), each with the series' period and
// key: the price change reminder reads the rhythm the Subscriptions and bills
// card found, never a category's name. Only a series the price rule may read
// (one fixed amount, each charge in this currency and on its own); "might
// repeat" and taken-off series are not listed, so never read.
export function seriesCharges(result: RepeatingChargesResult): ReminderChargeRow[] {
  return result.series.filter((series) => series.priceable).flatMap((series) => series.charges.map((charge) => ({
    accountId: charge.accountId,
    date: charge.date,
    description: series.payeeName,
    amountMinor: charge.amountMinor,
    currency: "SGD",
    period: series.period,
    seriesKey: series.seriesKey,
    payeeName: series.name,
    isForeign: charge.isForeign
  })));
}

// Splits as the Splits page computes them (open records only: nothing
// archived and nothing already inside a settle-up), reduced to what the
// rules read. The household view reads the first person's side, so a
// positive group balance means the second person owes the first.
export async function loadSplitRecords(db: D1Database) {
  const [groups, expenses, settlements, checkpoints] = await Promise.all([
    loadSplitGroups(db),
    loadSplitExpenses(db),
    loadSplitSettlements(db),
    loadSplitSettlementCheckpoints(db)
  ]);
  return { groups, expenses, settlements, checkpoints };
}

export function buildSplitsFacts(
  viewId: string,
  people: Array<{ id: string; name: string }>,
  { groups, expenses, settlements, checkpoints }: Awaited<ReturnType<typeof loadSplitRecords>>
): ReminderSplitsFacts {
  const perspective = viewId === "household" ? people[0]?.id ?? viewId : viewId;
  const personNameById = Object.fromEntries(people.map((person) => [person.id, person.name]));
  const page = buildSplitsPage(perspective, groups, expenses, settlements, [], [], "", personNameById, checkpoints);

  const openByGroup = new Map<string, { oldest: string; rate?: { date: string; basisPoints: number } }>();
  for (const item of page.activity) {
    if (item.settlementStatus !== "open") {
      continue;
    }
    const current = openByGroup.get(item.groupId) ?? { oldest: item.date };
    if (item.date < current.oldest) {
      current.oldest = item.date;
    }
    // The newest rate seen on an open record converts a foreign balance.
    if (item.fxRateBasisPoints && (!current.rate || item.date > current.rate.date)) {
      current.rate = { date: item.date, basisPoints: item.fxRateBasisPoints };
    }
    openByGroup.set(item.groupId, current);
  }

  const splitGroups: ReminderSplitGroup[] = page.groups.map((group) => ({
    id: group.id,
    name: group.name,
    currency: group.currency,
    balanceMinor: group.balanceMinor,
    oldestOpenDate: openByGroup.get(group.id)?.oldest,
    homeRateBasisPoints: openByGroup.get(group.id)?.rate?.basisPoints
  }));
  return {
    groups: splitGroups,
    settleUps: checkpoints.map((checkpoint) => ({
      id: checkpoint.id,
      fromPersonId: checkpoint.fromPersonId,
      toPersonId: checkpoint.toPersonId,
      amountMinor: checkpoint.amountMinor,
      currency: checkpoint.currency,
      settlementDate: checkpoint.settlementDate,
      status: checkpoint.status,
      settledAt: checkpoint.settledAt
    }))
  };
}

// Per month: the expenses still in Other for this view (counted as the
// Month page's wrap-up counts them, month-done.ts isLeftInOther), and the
// month's foreign currency estimates the bank has not confirmed among them
// (the wrap-up's own read). The months are read together.
async function loadMonthCloseFacts(db: D1Database, viewId: string, months: string[]): Promise<ReminderInputs["monthClose"]> {
  const read = await Promise.all(months.map(async (month) => {
    const [entries, estimates] = await Promise.all([
      loadEntries(db, month),
      db.prepare(MONTH_ESTIMATES_SQL).bind(DEFAULT_HOUSEHOLD_ID, `${month}-01`, lastDayOfMonth(month)).all<{ id: string }>()
    ]);
    const visible = filterEntriesForView(adjustEntriesForView(entries, viewId), viewId, "direct_plus_shared");
    const estimateIds = new Set(estimates.results.map((row) => row.id));
    return [month, {
      otherEntryCount: visible.filter(isLeftInOther).length,
      estimateCount: visible.filter((entry) => entry.entryType === "expense" && estimateIds.has(entry.id)).length
    }] as const;
  }));
  return Object.fromEntries(read);
}
