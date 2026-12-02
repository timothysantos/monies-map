import { buildAuditEventStatement } from "./app-repository-audit";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { payeeKey } from "./account-routines";
import { REPEATING_PERIODS, type RepeatingChoice, type RepeatingChoiceKind, type RepeatingMark, type RepeatingPeriod } from "./repeating-charges";

// The household's choices about Subscriptions and bills (DOMAIN.md
// "Repeating Charge", owner decision D3: one choice both people see): keep a
// charge on the list, take it off ("Not a subscription or bill"), show it
// again, or rename it. Each command reads first, then writes its row and its
// `repeating_charge_chosen` audit event in one db.batch(). Nothing here
// writes to entries, and no month total changes, so there are no month
// refresh markers. The table is additive: a reader tolerates it missing
// (no choices).

export const REPEATING_NAME_MAX = 40;
// A series key: the payee key (capitals, digits and spaces, as payeeKey
// writes it), its period and, for a series of one amount inside a busy
// payee, that amount.
const SERIES_KEY = /^[A-Z0-9][A-Z0-9 ]{0,119}\|(monthly|quarterly|half_yearly|yearly)(\|[1-9][0-9]{0,9})?$/;

export type RepeatingChoiceAction = "keep" | "take_off" | "show_again" | "rename" | "restore";
export const REPEATING_CHOICE_ACTIONS: readonly RepeatingChoiceAction[] = ["keep", "take_off", "show_again", "rename", "restore"];

export class RepeatingChoiceRefused extends Error {}

const isMissingTable = (error: unknown) => /no such table/i.test(String((error as Error)?.message ?? error));

export async function loadRepeatingChoices(db: D1Database): Promise<Record<string, RepeatingChoice>> {
  try {
    const result = await db.prepare("SELECT series_key, choice, display_name FROM repeating_charge_choices WHERE household_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ series_key: string; choice: RepeatingChoiceKind | null; display_name: string | null }>();
    return Object.fromEntries(result.results.map((row) => [row.series_key, { choice: row.choice, displayName: row.display_name }]));
  } catch (error) {
    if (isMissingTable(error)) {
      return {};
    }
    throw error;
  }
}

// The payee keys the household said are not a subscription or bill: the
// price change reminder stays quiet about them.
export function notRepeatingPayeeKeys(choices: Record<string, RepeatingChoice>): Set<string> {
  return new Set(Object.entries(choices)
    .filter(([, value]) => value.choice === "not_repeating")
    .map(([key]) => key.slice(0, key.indexOf("|"))));
}

function readName(value: unknown) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new RepeatingChoiceRefused("Give the name as words.");
  }
  const name = value.replace(/\s+/g, " ").trim();
  if (name.length > REPEATING_NAME_MAX) {
    throw new RepeatingChoiceRefused(`Keep the name to ${REPEATING_NAME_MAX} characters.`);
  }
  return name || null;
}

function nextState(current: RepeatingChoice, input: { action: RepeatingChoiceAction; displayName?: unknown; choice?: unknown }): RepeatingChoice {
  switch (input.action) {
    case "keep":
      return { ...current, choice: "kept" };
    case "take_off":
      return { ...current, choice: "not_repeating" };
    case "show_again":
      return { ...current, choice: null };
    case "rename":
      return { ...current, displayName: readName(input.displayName) };
    case "restore": {
      // Undo: back to the state a command reported as `previous`.
      const choice = input.choice === null || input.choice === undefined ? null : input.choice;
      if (choice !== null && choice !== "kept" && choice !== "not_repeating") {
        throw new RepeatingChoiceRefused("That choice is not one the list knows.");
      }
      return { choice: choice as RepeatingChoiceKind | null, displayName: readName(input.displayName) };
    }
    default:
      throw new RepeatingChoiceRefused("That is not a choice the list knows.");
  }
}

function describe(seriesKey: string, state: RepeatingChoice) {
  const payee = seriesKey.slice(0, seriesKey.indexOf("|"));
  const what = state.choice === "kept" ? "kept on the list" : state.choice === "not_repeating" ? "taken off the list" : "shown as found";
  return `Subscriptions and bills: ${payee} ${what}${state.displayName ? `, named "${state.displayName}"` : ""}.`;
}

/**
 * Keep, take off, show again, rename or restore one series. Returns the
 * choice before (for Undo) and after.
 */
export async function chooseRepeatingCharge(
  db: D1Database,
  input: { seriesKey: unknown; action: unknown; displayName?: unknown; choice?: unknown; personId?: string | null }
): Promise<{ seriesKey: string; previous: RepeatingChoice; current: RepeatingChoice }> {
  const seriesKey = typeof input.seriesKey === "string" ? input.seriesKey : "";
  if (!SERIES_KEY.test(seriesKey)) {
    throw new RepeatingChoiceRefused("That charge was not found.");
  }
  if (!REPEATING_CHOICE_ACTIONS.includes(input.action as RepeatingChoiceAction)) {
    throw new RepeatingChoiceRefused("That is not a choice the list knows.");
  }
  const row = await db.prepare("SELECT choice, display_name FROM repeating_charge_choices WHERE household_id = ? AND series_key = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, seriesKey)
    .first<{ choice: RepeatingChoiceKind | null; display_name: string | null }>();
  const previous: RepeatingChoice = { choice: row?.choice ?? null, displayName: row?.display_name ?? null };
  const current = nextState(previous, { action: input.action as RepeatingChoiceAction, displayName: input.displayName, choice: input.choice });

  const write = current.choice === null && current.displayName === null
    ? db.prepare("DELETE FROM repeating_charge_choices WHERE household_id = ? AND series_key = ?").bind(DEFAULT_HOUSEHOLD_ID, seriesKey)
    : db.prepare(`
        INSERT INTO repeating_charge_choices (household_id, series_key, choice, display_name, updated_by_person_id, updated_at)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT (household_id, series_key) DO UPDATE SET
          choice = excluded.choice,
          display_name = excluded.display_name,
          updated_by_person_id = excluded.updated_by_person_id,
          updated_at = CURRENT_TIMESTAMP
      `).bind(DEFAULT_HOUSEHOLD_ID, seriesKey, current.choice, current.displayName, input.personId ?? null);
  await db.batch([
    write,
    buildAuditEventStatement(db, {
      entityType: "repeating_charge",
      entityId: seriesKey,
      action: "repeating_charge_chosen",
      detail: describe(seriesKey, current)
    })
  ]);
  return { seriesKey, previous, current };
}

// ---- Said by hand on an entry ----------------------------------------------
//
// "Repeats" on an expense's card (DOMAIN.md "Repeating Charge", "said by
// hand"): how often it comes and, if the person knows, the last month. One
// row per payee (or, for a payee charged several times a month, per payee
// and amount), the whole household's, in `repeating_charge_marks`. Each
// command reads first, then writes its row and its `repeating_charge_marked`
// audit event in one db.batch(). Nothing here writes to entries. The table
// is additive: a reader tolerates it missing (no marks).

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export async function loadRepeatingMarks(db: D1Database): Promise<RepeatingMark[]> {
  try {
    const result = await db.prepare("SELECT payee_key, amount_minor, period, ends_month FROM repeating_charge_marks WHERE household_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ payee_key: string; amount_minor: number; period: RepeatingPeriod; ends_month: string | null }>();
    return result.results
      .filter((row) => REPEATING_PERIODS.includes(row.period))
      .map((row) => ({
        payeeKey: row.payee_key,
        amountMinor: row.amount_minor > 0 ? row.amount_minor : null,
        period: row.period,
        endsMonth: row.ends_month && MONTH.test(row.ends_month) ? row.ends_month : null
      }));
  } catch (error) {
    if (isMissingTable(error)) {
      return [];
    }
    throw error;
  }
}

// The choices and the marks in one statement (a page read stays one step and
// one round trip). A database without the marks table (not migrated yet)
// falls back to the choices alone; without either, nothing.
export async function loadRepeatingChoicesAndMarks(db: D1Database): Promise<{ choices: Record<string, RepeatingChoice>; marks: RepeatingMark[] }> {
  try {
    const result = await db.prepare(`
        SELECT 'choice' AS kind, series_key AS key_text, choice, display_name, 0 AS amount_minor, NULL AS period, NULL AS ends_month
        FROM repeating_charge_choices WHERE household_id = ?
        UNION ALL
        SELECT 'mark', payee_key, NULL, NULL, amount_minor, period, ends_month
        FROM repeating_charge_marks WHERE household_id = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, DEFAULT_HOUSEHOLD_ID)
      .all<{ kind: string; key_text: string; choice: RepeatingChoiceKind | null; display_name: string | null; amount_minor: number; period: RepeatingPeriod | null; ends_month: string | null }>();
    const choices: Record<string, RepeatingChoice> = {};
    const marks: RepeatingMark[] = [];
    for (const row of result.results) {
      if (row.kind === "choice") {
        choices[row.key_text] = { choice: row.choice, displayName: row.display_name };
      } else if (row.period && REPEATING_PERIODS.includes(row.period)) {
        marks.push({
          payeeKey: row.key_text,
          amountMinor: row.amount_minor > 0 ? row.amount_minor : null,
          period: row.period,
          endsMonth: row.ends_month && MONTH.test(row.ends_month) ? row.ends_month : null
        });
      }
    }
    return { choices, marks };
  } catch (error) {
    if (isMissingTable(error)) {
      return { choices: await loadRepeatingChoices(db), marks: [] };
    }
    throw error;
  }
}

export type RepeatingMarkAction = "set" | "clear" | "restore";
// What a mark was before a command, for Undo: null when there was none.
export type RepeatingMarkState = { period: RepeatingPeriod; endsMonth: string | null } | null;

const PERIOD_WORDS: Record<RepeatingPeriod, string> = {
  monthly: "every month",
  quarterly: "every 3 months",
  half_yearly: "every 6 months",
  yearly: "every year"
};

function readPeriod(value: unknown): RepeatingPeriod {
  if (!REPEATING_PERIODS.includes(value as RepeatingPeriod)) {
    throw new RepeatingChoiceRefused("Say how often it comes.");
  }
  return value as RepeatingPeriod;
}

function readEndsMonth(value: unknown, entryMonth: string): string | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (typeof value !== "string" || !MONTH.test(value)) {
    throw new RepeatingChoiceRefused("Give the last month as a month.");
  }
  if (value < entryMonth) {
    throw new RepeatingChoiceRefused("The last month can't be before this charge.");
  }
  return value;
}

// A payee charged more than once in one month around this charge (its
// month and the two before): a mark then covers only charges of about this
// amount, so an app store's other charges stay apart.
export const REPEATING_MARK_BUSY_SQL = `
  SELECT COUNT(*) AS charges
  FROM transactions
  WHERE household_id = ?
    AND description = ?
    AND entry_type = 'expense'
    AND transaction_date >= ?
    AND transaction_date <= ?
  GROUP BY substr(transaction_date, 1, 7)
  ORDER BY charges DESC
  LIMIT 1
`;

function shiftMonth(month: string, count: number) {
  const [year, monthNumber] = month.split("-").map(Number);
  const index = year * 12 + (monthNumber - 1) + count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/**
 * Say an expense repeats (set), take that back (clear), or put back what it
 * was (restore, for Undo). Answers the mark's payee and amount and its state
 * before and after.
 */
export async function markRepeatingCharge(
  db: D1Database,
  input: { entryId: unknown; action: unknown; period?: unknown; endsMonth?: unknown; previous?: unknown; personId?: string | null }
): Promise<{ entryId: string; payeeKey: string; amountMinor: number | null; previous: RepeatingMarkState; current: RepeatingMarkState }> {
  const entryId = typeof input.entryId === "string" ? input.entryId : "";
  const action = input.action as RepeatingMarkAction;
  if (!entryId || !["set", "clear", "restore"].includes(action)) {
    throw new RepeatingChoiceRefused("That entry was not found.");
  }
  const entry = await db.prepare(`
      SELECT description, amount_minor, entry_type, transaction_date
      FROM transactions WHERE household_id = ? AND id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, entryId)
    .first<{ description: string; amount_minor: number; entry_type: string; transaction_date: string }>();
  if (!entry) {
    throw new RepeatingChoiceRefused("That entry was not found.");
  }
  if (entry.entry_type !== "expense" || entry.amount_minor <= 0) {
    throw new RepeatingChoiceRefused("Only money going out can repeat.");
  }
  const key = payeeKey(entry.description);
  if (!key || key.length > 120) {
    throw new RepeatingChoiceRefused("This entry needs a description first.");
  }
  const entryMonth = entry.transaction_date.slice(0, 7);
  const [busy, existing] = await Promise.all([
    db.prepare(REPEATING_MARK_BUSY_SQL)
      .bind(DEFAULT_HOUSEHOLD_ID, entry.description, `${shiftMonth(entryMonth, -2)}-01`, `${entryMonth}-31`)
      .first<{ charges: number }>(),
    loadRepeatingMarks(db)
  ]);
  const own = existing.filter((mark) => mark.payeeKey === key);
  // The payee's own mark: the whole payee's, else the one of about this
  // amount. A new mark covers one amount only when the payee is busy.
  const whole = own.find((mark) => mark.amountMinor === null);
  const sameAmount = own.find((mark) => mark.amountMinor !== null
    && Math.abs(mark.amountMinor - entry.amount_minor) <= Math.max(100, mark.amountMinor * 0.05));
  const found = whole ?? sameAmount ?? null;
  const amountMinor = found ? found.amountMinor : (busy?.charges ?? 0) > 1 ? entry.amount_minor : null;
  const previous: RepeatingMarkState = found ? { period: found.period, endsMonth: found.endsMonth } : null;

  let current: RepeatingMarkState;
  if (action === "set") {
    current = { period: readPeriod(input.period), endsMonth: readEndsMonth(input.endsMonth, entryMonth) };
  } else if (action === "clear") {
    current = null;
  } else {
    const before = input.previous as { period?: unknown; endsMonth?: unknown } | null | undefined;
    current = before ? { period: readPeriod(before.period), endsMonth: readEndsMonth(before.endsMonth, "0000-01") } : null;
  }

  const amountKey = amountMinor ?? 0;
  const write = current === null
    ? db.prepare("DELETE FROM repeating_charge_marks WHERE household_id = ? AND payee_key = ? AND amount_minor = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, key, amountKey)
    : db.prepare(`
        INSERT INTO repeating_charge_marks (household_id, payee_key, amount_minor, period, ends_month, entry_id, updated_by_person_id, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT (household_id, payee_key, amount_minor) DO UPDATE SET
          period = excluded.period,
          ends_month = excluded.ends_month,
          entry_id = excluded.entry_id,
          updated_by_person_id = excluded.updated_by_person_id,
          updated_at = CURRENT_TIMESTAMP
      `).bind(DEFAULT_HOUSEHOLD_ID, key, amountKey, current.period, current.endsMonth, entryId, input.personId ?? null);
  const said = current
    ? `repeats ${PERIOD_WORDS[current.period]}${current.endsMonth ? ` until ${current.endsMonth}` : ""}`
    : "no longer said to repeat";
  await db.batch([
    write,
    buildAuditEventStatement(db, {
      entityType: "repeating_charge",
      entityId: amountMinor ? `${key}|${amountMinor}` : key,
      action: "repeating_charge_marked",
      detail: `Subscriptions and bills: ${key}${amountMinor ? " (one amount)" : ""} ${said}.`
    })
  ]);
  return { entryId, payeeKey: key, amountMinor, previous, current };
}
