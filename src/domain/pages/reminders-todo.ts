// The reads behind the To do kinds in GET /api/reminders (owner decision,
// 2026-12-18; DOMAIN.md "Reminder", docs/audits/reminders.md "To do reads").
// Everything starts with the reminders' other reads, in the same wave: the
// core reads go in ONE db.batch() (one round trip), and the waiting files,
// whose table is additive, in one statement of their own that reads as "none"
// when the table is missing. The rest waits only for reads the reminders
// already make (accounts, people, split records). Read-only: nothing here
// writes, sweeps or calls a model, and no file's bytes are read.
//
// - Check my books' Needs fixing, cheap checks only: the check-up's own
//   unlinked-transfer read (UNMATCHED_TRANSFERS_SQL, the same window and
//   limits) and its "This is fine" list, judged by its own detector and
//   clear pair rule. The full report still runs only on /check.
// - Possible split links: the Splits page's own matching over the imported
//   rows near the records waiting for a match, read in one step.
// - Category suggestions: the Settings list (pending, not covered by a rule).
// - The scheduled check: the bank accounts' entries over the account
//   routines' window, the read the Summary account pills make for it, judged
//   by account-routines.ts with the statements the reminders already read.
import { DEFAULT_HOUSEHOLD_ID } from "../app-repository-constants";
import { SCHEDULED_BALANCE_MAX_AGE_DAYS, accountRoutineWindowStart, buildAccountRoutineFacts, type RoutineEntryRow } from "../account-routines";
import {
  CATEGORY_MATCH_RULE_SUGGESTIONS_SQL,
  CATEGORY_MATCH_RULES_SQL,
  pendingCategorySuggestions,
  toCategoryMatchRule,
  type CategoryMatchRuleRow,
  type CategoryMatchRuleSuggestionRow
} from "../app-repository-category-match-rules";
import { CHECKUP_DISMISSAL_PREFIX, CHECKUP_DISMISSAL_PREFIX_END, MAX_CHECKUP_DISMISSALS } from "../app-repository-ledger-checkup";
import { awaitingMatchIdsSql, matchSplitRecordsToRows, splitMatchRowsForWaitingSql, type SplitMatchRow } from "../app-repository-splits";
import { findClearTransferPairs } from "../ledger-checkup/clear-transfer-pairs";
import { addDays } from "../ledger-checkup/helpers";
import { TRANSFER_LOOKBACK_DAYS, UNMATCHED_TRANSFERS_SQL, buildUnmatchedTransferFacts } from "../ledger-checkup/loader";
import { runLedgerCheckup } from "../ledger-checkup/runner";
import type { CheckupFacts } from "../ledger-checkup/registry";
import type { AccountFact, CheckupContext } from "../ledger-checkup/types";
import { detectUnmatchedTransfers } from "../ledger-checkup/unmatched-transfers";
import { splitMatchMatchesView } from "../splits-projection";
import { isoDateInAppTimeZone } from "../../lib/app-calendar";
import type { SplitExpenseDto, SplitSettlementDto } from "../../types/dto";
import type { ReminderAccount, ReminderInputs } from "../reminders/facts";

type Row = Record<string, string | number | null>;

export const WAITING_FILES_TODO_SQL = `
  SELECT COUNT(*) AS waiting, MAX(received_at) AS newest_at,
    (SELECT id FROM waiting_files AS newest WHERE newest.household_id = ? AND newest.status = 'waiting' AND newest.expires_at > ? ORDER BY newest.received_at DESC, newest.id DESC LIMIT 1) AS newest_id
  FROM waiting_files
  WHERE household_id = ? AND status = 'waiting' AND expires_at > ?
`;

// The bank accounts' entries the scheduled check reads (the routine window),
// only for accounts with a statement recent enough for it to speak
// (SCHEDULED_BALANCE_MAX_AGE_DAYS): any other account is silent anyway. The
// category is not read (the scheduled check never uses it).
export const ROUTINE_BANK_ENTRIES_SQL = `
  SELECT transactions.id, transactions.account_id, transactions.transaction_date, transactions.description,
    transactions.amount_minor, transactions.entry_type, transactions.transfer_direction, transactions.transfer_group_id,
    NULL AS category_name
  FROM transactions
  INNER JOIN accounts ON accounts.id = transactions.account_id
  WHERE transactions.household_id = ? AND accounts.account_kind = 'bank' AND transactions.transaction_date >= ?
    AND transactions.account_id IN (
      SELECT account_id FROM account_balance_checkpoints WHERE household_id = ? AND statement_end_date >= ?
    )
`;

export type TodoFacts = Pick<ReminderInputs, "upcomingShortfalls" | "ledgerFindings" | "clearTransferPairs" | "waitingFiles" | "splitLinkIds" | "categorySuggestionIds">;

const NO_TODO: TodoFacts = {};

const isMissingTable = (error: unknown) => /no such table/i.test(String((error as Error)?.message ?? error));

// The waiting files, counted (their bytes are never read). A missing table
// is the feature switched off: none.
async function loadWaitingFiles(db: D1Database, now: Date): Promise<ReminderInputs["waitingFiles"]> {
  const nowIso = now.toISOString();
  try {
    const row = await db.prepare(WAITING_FILES_TODO_SQL)
      .bind(DEFAULT_HOUSEHOLD_ID, nowIso, DEFAULT_HOUSEHOLD_ID, nowIso)
      .first<{ waiting: number; newest_at: string | null; newest_id: string | null }>();
    const count = Number(row?.waiting ?? 0);
    if (!count || !row?.newest_at || !row.newest_id) {
      return undefined;
    }
    return { count, newestId: row.newest_id, newestDate: isoDateInAppTimeZone(new Date(row.newest_at)) };
  } catch (error) {
    if (isMissingTable(error)) {
      return undefined;
    }
    throw error;
  }
}

function accountFacts(accounts: ReminderAccount[]): Map<string, AccountFact> {
  return new Map(accounts.map((account): [string, AccountFact] => [account.id, {
    id: account.id,
    name: account.name,
    kind: account.kind as AccountFact["kind"],
    ownerPersonId: account.ownerPersonId ?? null,
    isJoint: account.isJoint,
    isActive: account.isActive,
    currency: account.currency,
    openingBalanceMinor: 0,
    lastEntryDate: account.latestDate ?? null
  }]));
}

function dismissalsFrom(rows: Row[]) {
  const dismissals = new Map<string, string>();
  for (const row of rows) {
    try {
      const value = JSON.parse(String(row.value_json)) as { evidenceKey?: unknown };
      if (typeof value.evidenceKey === "string") {
        dismissals.set(String(row.key).slice(CHECKUP_DISMISSAL_PREFIX.length), value.evidenceKey);
      }
    } catch {
      // An unreadable row dismisses nothing.
    }
  }
  return dismissals;
}

/**
 * Starts every To do read now and resolves once the reads it shares with the
 * reminders (accounts, people, split records) have answered.
 */
export async function loadTodoFacts(
  db: D1Database,
  today: string,
  shared: {
    accounts: Promise<ReminderAccount[]>;
    people: Promise<Array<{ id: string; name: string }>>;
    viewId: Promise<string>;
    splitRecords: Promise<{ expenses: SplitExpenseDto[]; settlements: SplitSettlementDto[] }>;
  },
  now = new Date()
): Promise<TodoFacts> {
  const household = DEFAULT_HOUSEHOLD_ID;
  const awaitingExpenses = awaitingMatchIdsSql("split_expenses");
  const awaitingSettlements = awaitingMatchIdsSql("split_settlements");
  const splitRows = splitMatchRowsForWaitingSql();
  const batchRead = db.batch([
    db.prepare(UNMATCHED_TRANSFERS_SQL).bind(household, addDays(today, -TRANSFER_LOOKBACK_DAYS), addDays(today, -7), household),
    db.prepare("SELECT key, value_json FROM app_settings WHERE key >= ? AND key < ? LIMIT ?")
      .bind(CHECKUP_DISMISSAL_PREFIX, CHECKUP_DISMISSAL_PREFIX_END, MAX_CHECKUP_DISMISSALS + 1),
    db.prepare(CATEGORY_MATCH_RULE_SUGGESTIONS_SQL).bind(household),
    db.prepare(CATEGORY_MATCH_RULES_SQL).bind(household),
    db.prepare(awaitingExpenses.sql).bind(...awaitingExpenses.binds),
    db.prepare(awaitingSettlements.sql).bind(...awaitingSettlements.binds),
    db.prepare(splitRows.sql).bind(...splitRows.binds),
    db.prepare(ROUTINE_BANK_ENTRIES_SQL).bind(household, accountRoutineWindowStart(today), household, addDays(today, -SCHEDULED_BALANCE_MAX_AGE_DAYS))
  ]);
  const [results, waitingFiles, accounts, people, viewId, splitRecords] = await Promise.all([
    batchRead.catch((error) => {
      // To do is optional: a failed read leaves the reminders as they were.
      console.error("To do reads failed", error instanceof Error ? error.name : "unknown");
      return null;
    }),
    loadWaitingFiles(db, now),
    shared.accounts,
    shared.people,
    shared.viewId,
    shared.splitRecords
  ]);
  if (!results) {
    return { ...NO_TODO, waitingFiles };
  }
  const [transferRows, dismissalRows, suggestionRows, ruleRows, expenseIdRows, settlementIdRows, matchRows, bankRows] = results.map((result) => (result.results ?? []) as Row[]);

  // Needs fixing: the check-up's own detector, runner (dismissals, the
  // per-kind cap) and clear pair rule over its own transfer read.
  const context: CheckupContext = { today, accounts: accountFacts(accounts), people: new Map(people.map((person) => [person.id, person.name])) };
  const transfers = buildUnmatchedTransferFacts(transferRows, new Set());
  const dismissals = dismissalsFrom(dismissalRows);
  const report = runLedgerCheckup({ context, transfers, incomplete: [] } as unknown as CheckupFacts, dismissals, {
    includeDismissed: true,
    detectors: [{ id: "unmatched-transfers", kinds: ["unmatched_transfer"], run: (facts) => detectUnmatchedTransfers(facts.transfers, facts.context) }]
  });
  const clearPairs = findClearTransferPairs(transfers, context, { dismissals });

  // Possible split links, as the Splits page finds them for this view.
  const expenseIds = new Set(expenseIdRows.map((row) => String(row.id)));
  const settlementIds = new Set(settlementIdRows.map((row) => String(row.id)));
  const expenses = splitRecords.expenses.filter((item) => expenseIds.has(item.id));
  const settlements = splitRecords.settlements.filter((item) => settlementIds.has(item.id));
  const splitLinkIds = matchSplitRecordsToRows(expenses, settlements, matchRows as SplitMatchRow[])
    .filter((match) => splitMatchMatchesView(match, expenses, settlements, viewId))
    .map((match) => match.id);

  const categorySuggestionIds = pendingCategorySuggestions(
    suggestionRows as CategoryMatchRuleSuggestionRow[],
    (ruleRows as CategoryMatchRuleRow[]).map(toCategoryMatchRule)
  ).map((suggestion) => suggestion.id);

  // The scheduled check, per bank account, from the statements already read.
  const routines = buildAccountRoutineFacts({
    accounts: accounts.map((account) => ({
      id: account.id,
      name: account.name,
      kind: account.kind,
      ownerPersonId: account.ownerPersonId,
      checkpointHistory: account.checkpoints.map((checkpoint) => ({ ...checkpoint, computedBalanceMinor: 0, deltaMinor: 0 }))
    })),
    transactions: bankRows as unknown as RoutineEntryRow[],
    today
  });
  const upcomingShortfalls = [...routines].flatMap(([accountId, facts]) => (facts.upcomingShortfall ? [{ accountId, shortfall: facts.upcomingShortfall }] : []));

  return {
    upcomingShortfalls,
    ledgerFindings: report.findings.map((finding) => ({
      id: finding.id,
      kind: finding.kind,
      tier: finding.tier,
      evidenceKey: finding.evidenceKey,
      dismissed: finding.dismissed,
      personIds: finding.personIds
    })),
    clearTransferPairs: clearPairs.map((pair) => ({ findingId: pair.findingId })),
    waitingFiles,
    splitLinkIds,
    categorySuggestionIds
  };
}
