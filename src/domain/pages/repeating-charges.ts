import { todayInAppTimeZone } from "../../lib/app-calendar";
import { DEFAULT_HOUSEHOLD_ID } from "../app-repository-constants";
import { buildLinkedSplitShareMap, LINKED_SPLIT_SHARES_SQL, type LinkedSplitShareRow } from "../app-repository-entries";
import { loadRepeatingChoices, loadRepeatingChoicesAndMarks, loadRepeatingMarks } from "../app-repository-repeating-charges";
import { addDays, addMonths } from "../money-signals/format";
import { payeeKey } from "../account-routines";
import { REMINDER_THRESHOLDS } from "../reminders/thresholds";
import { buildPaceDto, type PaceDto } from "./pace-facts";
import { personEntryAmountMinor } from "../person-entry-amount";
import { effectiveScopeForView } from "../person-view-scope";
import {
  findRepeatingCharges,
  planRepeatingCharges,
  repeatingMonthTotal,
  repeatingWindowStart,
  type PlanRepeatingCharge,
  type RepeatingChargeRow,
  type RepeatingChargesResult,
  type RepeatingChoice,
  type RepeatingPeriod,
  type RepeatingSeries
} from "../repeating-charges";
import { resolvePageViewId } from "../route-context";
import type { EntryDto, PersonScope } from "../../types/dto";

// GET /api/repeating-charges (DOMAIN.md "Repeating Charge"): Summary's
// "Subscriptions and bills" card for one view and scope. Read-only, no AI,
// not part of any first-screen payload: the card asks for it only once the
// top summary is usable. Every read starts at once (one step): the charges
// grouped in SQL by description and month, the accounts with each one's
// latest entry date, the people, the household's choices and, for a person
// view only, the split shares of the window (so a person's charge is their
// share, the rule every figure uses).

export interface RepeatingSeriesDto {
  key: string;
  name: string;
  // The payee as the statement says it, when the household renamed it.
  payee?: string;
  // A series of one amount inside a payee charged several times a month:
  // that amount, shown beside the name.
  amountTag?: number;
  period: RepeatingPeriod;
  kind: "fixed" | "varies";
  status: "active" | "late" | "stopped" | "might_repeat" | "taken_off";
  kept?: true;
  // Said by hand on an entry, and its last month when one was given.
  handMarked?: true;
  endsMonth?: string;
  category: string;
  account: string;
  usualDay: number;
  nextDate: string;
  runLength: number;
  latest: { date: string; amountMinor: number; ids: string[] };
  lowMinor: number;
  highMinor: number;
  focus: { amountMinor: number; ids: string[] };
  year: { amountMinor: number; ids: string[] };
  wentUp?: { fromMinor: number; fromDate: string; fromIds: string[]; toMinor: number; date: string; toIds: string[] };
  lastSeenMonth?: string;
}

export interface RepeatingChargesDto {
  viewId: string;
  scope: PersonScope;
  today: string;
  focusMonth: string;
  yearStartMonth: string;
  // What the counted series' charges came to in the month before the focus
  // month: the base of the change note on Subscriptions and bills (one number,
  // no list).
  focusBeforeMinor: number;
  // Each month from the one before the year to the focus month that had a
  // listed charge: what the series were charged then, with the entries
  // (repeatingMonthTotal). Money insights' "Subscriptions and bills" reads it.
  // Left out when there is none (the reader takes it as empty).
  months?: Array<{ month: string; amountMinor: number; ids: string[] }>;
  series: RepeatingSeriesDto[];
  mightRepeat: RepeatingSeriesDto[];
  takenOff: RepeatingSeriesDto[];
  // If this keeps up (DOMAIN.md "Pace"), for today's month.
  pace?: PaceDto;
}

// The reads, exported so a test can check them against the indexes. Each
// group is one description in one month; its charges come as
// id~owner~amount~date, so a person view counts each at its own share and a
// payee charged several times a month can be read charge by charge.
export const REPEATING_CHARGES_SQL = `
  SELECT
    transactions.description,
    substr(transactions.transaction_date, 1, 7) AS month,
    MIN(transactions.transaction_date) AS first_date,
    SUM(transactions.amount_minor) AS amount_minor,
    GROUP_CONCAT(transactions.id || '~' || COALESCE(transactions.owner_person_id, '') || '~' || transactions.amount_minor || '~' || transactions.transaction_date) AS members,
    MAX(transactions.account_id) AS account_id,
    MAX(categories.name) AS category_name,
    MAX(CASE WHEN transactions.currency <> 'SGD' OR transactions.original_currency IS NOT NULL THEN 1 ELSE 0 END) AS is_foreign
  FROM transactions
  LEFT JOIN imports ON imports.id = transactions.import_id
  LEFT JOIN categories ON categories.id = transactions.category_id
  WHERE transactions.household_id = ?
    AND transactions.transaction_date >= ?
    AND transactions.transaction_date <= ?
    AND transactions.entry_type = 'expense'
    AND transactions.transfer_group_id IS NULL
    AND transactions.amount_minor > 0
    AND (transactions.import_id IS NULL OR imports.status = 'completed')
    AND (categories.name IS NULL OR lower(categories.name) NOT IN ('investments', 'savings'))
  GROUP BY transactions.description, month
`;

// The price change reminder's read of the same charges: one short row per
// description and month (a payee charged several times in one month is
// never read for a price change, the reminder's own guard), with short
// names, no entry ids and no category (a series the rule reads has one
// fixed amount, which no category changes): `t` is the first date as days
// since 1970-01-01, and `x` is 1 for another currency plus 2 for several
// charges.
//
// A price change shows only for 45 days from its first new charge, so a
// payee with no charge since then can never raise one, and the engine reads
// each payee on its own. So months come only for the descriptions charged
// since then; every other description is one bare row (`t` null), so a
// statement line that words a recent payee differently (a reference number
// that changes) is still fetched (REPEATING_REMINDER_MORE_SQL).
//
// Each description's months are grouped once (one pass of the date index);
// a window over those groups says whether the description was charged
// since the recent start. Binds: ?1 household, ?2 window start, ?3 today,
// ?4 the recent start (or, for the follow-up, a JSON array of descriptions).
const REMINDER_MONTHS_SQL = (only: string) => `
  SELECT
    transactions.description AS d,
    CAST(julianday(MIN(transactions.transaction_date)) - 2440587.5 AS INTEGER) AS t,
    SUM(transactions.amount_minor) AS a,
    MAX(transactions.account_id) AS c,
    MAX(CASE WHEN transactions.currency <> 'SGD' OR transactions.original_currency IS NOT NULL THEN 1 ELSE 0 END)
      + CASE WHEN COUNT(*) > 1 THEN 2 ELSE 0 END AS x,
    substr(transactions.transaction_date, 1, 7) AS m,
    MAX(transactions.transaction_date) AS last_date
  FROM transactions
  LEFT JOIN imports ON imports.id = transactions.import_id
  LEFT JOIN categories ON categories.id = transactions.category_id
  WHERE transactions.household_id = ?1
    AND transactions.transaction_date >= ?2
    AND transactions.transaction_date <= ?3
    AND transactions.entry_type = 'expense'
    AND transactions.transfer_group_id IS NULL
    AND transactions.amount_minor > 0
    AND (transactions.import_id IS NULL OR imports.status = 'completed')
    AND (categories.name IS NULL OR lower(categories.name) NOT IN ('investments', 'savings'))
    ${only}
  GROUP BY transactions.description, m
`;
export const REPEATING_REMINDER_SQL = `
  SELECT d, CASE WHEN recent THEN t END AS t, CASE WHEN recent THEN a END AS a, CASE WHEN recent THEN c END AS c, CASE WHEN recent THEN x END AS x
  FROM (
    SELECT d, t, a, c, x,
      MAX(last_date) OVER (PARTITION BY d) >= ?4 AS recent,
      ROW_NUMBER() OVER (PARTITION BY d ORDER BY m DESC) AS newest
    FROM (${REMINDER_MONTHS_SQL("")})
  )
  WHERE recent OR newest = 1
`;
// The months of older descriptions that turned out to be a recent payee's
// (rare: only when a statement words one payee differently).
export const REPEATING_REMINDER_MORE_SQL = `
  SELECT d, t, a, c, x FROM (${REMINDER_MONTHS_SQL("AND transactions.description IN (SELECT value FROM json_each(?4))")})
`;

// Money in of the last 4 months (pace-facts.ts reads what came in and the
// regular income still due), for the view: the household's, or a person's
// own.
export const PACE_INCOME_SQL = `
  SELECT transactions.description, transactions.transaction_date AS date, transactions.amount_minor, categories.name AS category_name
  FROM transactions
  LEFT JOIN categories ON categories.id = transactions.category_id
  WHERE transactions.household_id = ?
    AND transactions.transaction_date >= ?
    AND transactions.transaction_date <= ?
    AND transactions.entry_type = 'income'
    AND transactions.transfer_group_id IS NULL
    AND (? = 'household' OR transactions.owner_person_id = ?)
`;

export const REPEATING_ACCOUNTS_SQL = `
  SELECT
    accounts.id,
    accounts.account_name,
    accounts.is_joint,
    owners.display_name AS owner_name,
    (SELECT MAX(transaction_date) FROM transactions WHERE transactions.account_id = accounts.id) AS latest_date
  FROM accounts
  LEFT JOIN people AS owners ON owners.id = accounts.owner_person_id
  WHERE accounts.household_id = ?
`;

interface GroupedChargeRow {
  description: string;
  month: string;
  first_date: string;
  amount_minor: number;
  members: string;
  account_id: string;
  category_name: string | null;
  is_foreign: number;
}

interface AccountRow {
  id: string;
  account_name: string;
  is_joint: number;
  owner_name: string | null;
  latest_date: string | null;
}

type SplitShareMap = ReturnType<typeof buildLinkedSplitShareMap>;

async function loadPeople(db: D1Database) {
  const result = await db.prepare("SELECT id, display_name FROM people WHERE household_id = ? ORDER BY created_at")
    .bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; display_name: string }>();
  return result.results.map((row) => ({ id: row.id, name: row.display_name }));
}

async function loadSplitShares(db: D1Database, start: string, endExclusive: string): Promise<SplitShareMap> {
  const result = await db.prepare(LINKED_SPLIT_SHARES_SQL).bind(DEFAULT_HOUSEHOLD_ID, start, endExclusive).all<LinkedSplitShareRow>();
  return buildLinkedSplitShareMap(result.results);
}

// A person's own amount of a charge (personEntryAmountMinor, the one rule
// behind every person figure): their share of a split-linked entry, else
// the whole amount when they own it; null when it is not theirs in the scope.
function personAmount(charge: { id: string; ownerPersonId: string; amountMinor: number }, shares: SplitShareMap, personId: string, scope: PersonScope) {
  const linkedShares = shares.get(charge.id);
  const entry = {
    amountMinor: charge.amountMinor,
    ownershipType: "direct",
    linkedSplitExpenseId: linkedShares ? charge.id : undefined,
    linkedSplitShares: linkedShares,
    splits: charge.ownerPersonId ? [{ personId: charge.ownerPersonId, amountMinor: charge.amountMinor }] : []
  } as unknown as EntryDto;
  return personEntryAmountMinor(entry, personId, scope);
}

// Reads the household's choices (keep, rename, take off). A missing table
// means no choices.
export type LoadRepeatingChoices = (db: D1Database) => Promise<Record<string, RepeatingChoice>>;

// Every read starts at once (one step). The income read is the pace's, so
// only Summary's card asks for it.
async function readRepeating(
  db: D1Database,
  selectedViewId: string,
  selectedScope: PersonScope,
  today: string,
  loadChoices: LoadRepeatingChoices,
  withIncome: boolean
) {
  const start = repeatingWindowStart(today);
  const endExclusive = addDays(today, 1);
  // The usual loader reads the choices and the marks in one statement; a
  // test's own choices loader reads the marks beside it.
  const choicesAndMarks = loadChoices === loadRepeatingChoices
    ? loadRepeatingChoicesAndMarks(db)
    : Promise.all([loadChoices(db), loadRepeatingMarks(db)]).then(([choices, marks]) => ({ choices, marks }));
  const [people, grouped, accounts, { choices, marks }, splitShares, income] = await Promise.all([
    loadPeople(db),
    db.prepare(REPEATING_CHARGES_SQL).bind(DEFAULT_HOUSEHOLD_ID, start, today).all<GroupedChargeRow>(),
    db.prepare(REPEATING_ACCOUNTS_SQL).bind(DEFAULT_HOUSEHOLD_ID).all<AccountRow>(),
    choicesAndMarks,
    selectedViewId !== "household" ? loadSplitShares(db, start, endExclusive) : Promise.resolve(null),
    withIncome
      ? db.prepare(PACE_INCOME_SQL).bind(DEFAULT_HOUSEHOLD_ID, `${addMonths(today.slice(0, 7), -3)}-01`, today, selectedViewId, selectedViewId)
        .all<{ description: string; date: string; amount_minor: number; category_name: string | null }>()
      : Promise.resolve(null)
  ]);
  const viewId = resolvePageViewId(selectedViewId, people);
  const scope = effectiveScopeForView(viewId, selectedScope);
  const shares = viewId === "household" ? null : splitShares;

  const rows: RepeatingChargeRow[] = [];
  for (const group of grouped.results) {
    const members = String(group.members ?? "").split(",").filter(Boolean).map((member) => {
      const [id, ownerPersonId = "", amount = "0", date = group.first_date] = member.split("~");
      return { id, ownerPersonId, amountMinor: Number(amount), date };
    });
    let parts = members.map((member) => ({ id: member.id, date: member.date, amountMinor: member.amountMinor }));
    if (shares) {
      parts = members
        .map((member) => ({ id: member.id, date: member.date, amountMinor: personAmount(member, shares, viewId, scope) }))
        .filter((part): part is { id: string; date: string; amountMinor: number } => part.amountMinor !== null);
    }
    const amountMinor = shares ? parts.reduce((sum, part) => sum + part.amountMinor, 0) : group.amount_minor;
    if (!parts.length || amountMinor <= 0) {
      continue;
    }
    rows.push({
      ids: parts.map((part) => part.id).sort(),
      date: group.first_date,
      description: group.description,
      amountMinor,
      accountId: group.account_id,
      categoryName: group.category_name ?? "Other",
      entryType: "expense",
      isForeign: Boolean(group.is_foreign),
      ...(parts.length > 1 ? { parts } : {})
    });
  }

  const accountLatestDate: Record<string, string> = {};
  const accountLabel = new Map<string, string>();
  // The note names an account by its name; the same name on two accounts
  // carries its owner ("UOB One (Joyce)").
  const nameCount = new Map<string, number>();
  for (const account of accounts.results) nameCount.set(account.account_name, (nameCount.get(account.account_name) ?? 0) + 1);
  const accountNames: Record<string, string> = {};
  for (const account of accounts.results) {
    const owner = account.is_joint ? "shared" : account.owner_name ?? "";
    accountNames[account.id] = (nameCount.get(account.account_name) ?? 0) > 1 && owner ? `${account.account_name} (${owner})` : account.account_name;
  }
  for (const account of accounts.results) {
    accountLatestDate[account.id] = account.latest_date ?? "";
    const owner = account.is_joint ? "Shared" : account.owner_name ?? "";
    accountLabel.set(account.id, owner ? `${account.account_name} • ${owner}` : account.account_name);
  }

  const result = findRepeatingCharges({ today, rows, accountLatestDate, choices, marks });
  const toDto = (series: RepeatingSeries): RepeatingSeriesDto => ({
    key: series.seriesKey,
    name: series.name,
    ...(series.renamed ? { payee: series.payeeName } : {}),
    ...(series.amountTag !== undefined ? { amountTag: series.amountTag } : {}),
    period: series.period,
    kind: series.amountKind,
    status: series.status,
    ...(series.kept ? { kept: true as const } : {}),
    ...(series.handMarked ? { handMarked: true as const } : {}),
    ...(series.endsMonth ? { endsMonth: series.endsMonth } : {}),
    category: series.categoryName,
    account: accountLabel.get(series.accountId) ?? "",
    usualDay: series.usualDay,
    nextDate: series.nextDate,
    runLength: series.runLength,
    latest: series.latest,
    lowMinor: series.lastThree.lowMinor,
    highMinor: series.lastThree.highMinor,
    focus: series.focus,
    year: series.year,
    ...(series.wentUp ? { wentUp: { fromMinor: series.wentUp.fromMinor, fromDate: series.wentUp.lastOldDate, fromIds: series.wentUp.fromIds, toMinor: series.wentUp.toMinor, date: series.wentUp.firstNewDate, toIds: series.wentUp.toIds } } : {}),
    ...(series.lastSeenMonth ? { lastSeenMonth: series.lastSeenMonth } : {})
  });
  return { viewId, scope, rows, result, accountLatestDate, accountNames, income, toDto };
}

export async function buildRepeatingChargesDto(
  db: D1Database,
  selectedViewId = "household",
  selectedScope: PersonScope = "direct_plus_shared",
  today = todayInAppTimeZone(),
  loadChoices: LoadRepeatingChoices = loadRepeatingChoices
): Promise<RepeatingChargesDto> {
  const { viewId, scope, rows, result, accountLatestDate, accountNames, income, toDto } = await readRepeating(db, selectedViewId, selectedScope, today, loadChoices, true);
  const monthBefore = addMonths(result.focusMonth, -1);
  const months = monthsBetween(addMonths(result.yearStartMonth, -1), result.focusMonth)
    .map((month) => ({ month, ...repeatingMonthTotal(result, month) }))
    .filter((item) => item.amountMinor > 0);
  return {
    viewId,
    scope,
    today,
    focusMonth: result.focusMonth,
    yearStartMonth: result.yearStartMonth,
    focusBeforeMinor: repeatingMonthTotal(result, monthBefore).amountMinor,
    ...(months.length ? { months } : {}),
    series: result.series.map(toDto),
    mightRepeat: result.mightRepeat.map(toDto),
    takenOff: result.takenOff.map(toDto),
    pace: buildPaceDto({
      today,
      rows,
      result,
      accountLatestDate,
      accountNames,
      income: (income?.results ?? []).map((row) => ({ description: row.description, date: row.date, amountMinor: row.amount_minor, categoryName: row.category_name }))
    })
  };
}

// "If this keeps up" alone (pace-facts.ts, unchanged), for the month plan's
// read (pages/month-spend-plan.ts): the same reads and rules as Summary's
// card, without the card's own lists.
export async function buildPaceForView(
  db: D1Database,
  selectedViewId: string,
  selectedScope: PersonScope,
  today: string
): Promise<PaceDto> {
  const { rows, result, accountLatestDate, accountNames, income } = await readRepeating(db, selectedViewId, selectedScope, today, loadRepeatingChoices, true);
  return buildPaceDto({
    today,
    rows,
    result,
    accountLatestDate,
    accountNames,
    income: (income?.results ?? []).map((row) => ({ description: row.description, date: row.date, amountMinor: row.amount_minor, categoryName: row.category_name }))
  });
}

export interface RepeatingMonthDto {
  viewId: string;
  scope: PersonScope;
  today: string;
  month: string;
  // The listed series (on the list, counted) with a charge in the month.
  series: RepeatingSeriesDto[];
  // Each of the month's entries in one of them: entry id -> series key.
  entries: Record<string, string>;
  // "Of this repeats" on the month's plan lines (planRepeatingCharges).
  planCharges: PlanRepeatingCharge[];
}

// The listed series behind one month's entries (GET
// /api/repeating-charges/month): Entries' quiet repeat mark on a row and the
// "Repeats" row of an entry's card, both opening the same details sheet.
// The same reads and rules as Summary's card, without the pace.
export function repeatingMonthFromResult(result: RepeatingChargesResult, month: string) {
  const entries: Record<string, string> = {};
  const listed = result.series.filter((series) => {
    let inMonth = false;
    for (const charge of series.charges) {
      if (charge.date.slice(0, 7) === month) {
        inMonth = true;
        charge.ids.forEach((id) => { entries[id] = series.seriesKey; });
      }
    }
    return inMonth;
  });
  return { listed, entries };
}

export async function buildRepeatingMonthDto(
  db: D1Database,
  month: string,
  selectedViewId = "household",
  selectedScope: PersonScope = "direct_plus_shared",
  today = todayInAppTimeZone()
): Promise<RepeatingMonthDto> {
  const { viewId, scope, result, toDto } = await readRepeating(db, selectedViewId, selectedScope, today, loadRepeatingChoices, false);
  const { listed, entries } = repeatingMonthFromResult(result, month);
  return { viewId, scope, today, month, series: listed.map(toDto), entries, planCharges: planRepeatingCharges(result, month, today) };
}

// The household's listed series for the price change reminder
// (src/domain/pages/reminders.ts): the same rules as Summary's card, in the
// household view, over the reminders' own read of the accounts (with each
// one's latest entry date), so it adds only the charges and one read of the
// choices and marks.
// Every month from `from` to `to`, both included.
function monthsBetween(from: string, to: string) {
  const months: string[] = [];
  for (let month = from; month <= to; month = addMonths(month, 1)) months.push(month);
  return months;
}

type ReminderMonthRow = { d: string; t: number | null; a: number; c: string; x: number };

// The first day a price change still showing today could have started.
export function reminderRecentStart(today: string) {
  return addDays(today, -REMINDER_THRESHOLDS.priceChange.showDays);
}

export async function findHouseholdRepeating(
  db: D1Database,
  today: string,
  accountLatestDateRead: Promise<Record<string, string>>
): Promise<RepeatingChargesResult> {
  const start = repeatingWindowStart(today);
  const [grouped, { choices, marks }, accountLatestDate] = await Promise.all([
    db.prepare(REPEATING_REMINDER_SQL).bind(DEFAULT_HOUSEHOLD_ID, start, today, reminderRecentStart(today))
      .all<ReminderMonthRow>(),
    loadRepeatingChoicesAndMarks(db),
    accountLatestDateRead
  ]);
  const months = grouped.results.filter((group) => group.t !== null);
  const recentPayees = new Set(months.map((group) => payeeKey(group.d)));
  const others = grouped.results.filter((group) => group.t === null && recentPayees.has(payeeKey(group.d))).map((group) => group.d);
  if (others.length) {
    const more = await db.prepare(REPEATING_REMINDER_MORE_SQL).bind(DEFAULT_HOUSEHOLD_ID, start, today, JSON.stringify(others)).all<ReminderMonthRow>();
    months.push(...more.results);
  }
  const rows: RepeatingChargeRow[] = months.map((group, index) => ({
    // Ids only tell the rows apart here; a month of several charges keeps
    // that it was several (never priced).
    ids: group.x & 2 ? [`r${index}.0`, `r${index}.1`] : [`r${index}`],
    date: new Date(Number(group.t) * 86_400_000).toISOString().slice(0, 10),
    description: group.d,
    amountMinor: group.a,
    accountId: group.c,
    categoryName: "",
    entryType: "expense",
    isForeign: Boolean(group.x & 1)
  }));
  return findRepeatingCharges({ today, rows, accountLatestDate, choices, marks });
}
